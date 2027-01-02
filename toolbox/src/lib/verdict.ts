import { PAGES_AT_ONCE, PAGES_PER_RUN, pagesOfOption, shareOut } from "./documents.ts";
import type { DocumentRuling } from "./document-rulings.ts";
import { asksForTheRest, onlyOnExempt, type ExemptDocuments } from "./exemption.ts";
import { aboutPlace, observationContradictions, type Contradiction, type DossierContradiction } from "./contradictions.ts";
import { DISPUTED_PICTURE } from "./picture-dispute.ts";
import { emptyOutcome, walkCutShort, type EmptyOutcome } from "./empty-outcome.ts";
import { budgetOutPointNl, writeOriginsNl, writeOriginsOf } from "./writes.ts";

export const OUTCOMES = ["passed", "failed", "inapplicable", "cantTell"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export interface Observation {
  checkedNl: string;
  howNl: string;
  observedNl: string;
  evidence: string[];
  /** Version 2: what follows from what was seen, so that nothing that is wrong stays behind as a remark. */
  ruling?: (typeof CANDIDATE_RULINGS)[number];
  /** With "finding": the key of the finding it supports. */
  finding?: string;
  /**
   * The rules a rule engine failed in the dossier that this observation settles, such as
   * "aria-roles". One observation covers a rule for one kind of element, or several rules on the
   * same elements; a rule that fails on different kinds of element may be split over observations.
   */
  engineRules?: string[];
}

/**
 * Where a finding is. A selector alone cannot be traced back in a source that is not HTML, so a
 * location also carries words of the page itself: the heading it stands under, and the text of
 * the element or of the sentence around it.
 */
export interface Location {
  page: string;
  where: string;
  /** The nearest heading above the place, as the page has it. */
  heading?: string;
  /** The text of the element (a link text, a label) or of the sentence around it, as the page has it. */
  text?: string;
  /** The finding is about the page as a whole (its title, its language): there is no place on it to point at. */
  wholePage?: boolean;
}

/**
 * How bad a finding is, the worst first. "blokkerend": a function works for nobody, with or
 * without a disability. The other three weigh what a group of visitors cannot do. An
 * evaluation from before the highest step existed has only those three.
 */
export const SEVERITIES = ["blokkerend", "hoog", "midden", "laag"] as const;
export type Severity = (typeof SEVERITIES)[number];
/** The place of a severity in the order of a work list: the worst first. */
export const severityRank = (severity: Severity): number => SEVERITIES.indexOf(severity);

export interface Finding {
  titleNl: string;
  observedNl: string;
  impactNl: string;
  fixNl: string;
  severity: Severity;
  owner: "content" | "design" | "techniek" | "leverancier";
  component: string | null;
  locations: Location[];
  pagesAffected: string;
  evidence: string[];
  /** Version 2: a short key ("F1" from the judge, "V1" from the verifier) so a candidate ruling and the verification can point at the finding. */
  key?: string;
}

/**
 * A recommendation: a pattern that makes the site better and that the norm does not require. It
 * never changes the outcome. Only a rule in the section "Aanbevelingen" of the procedure can give
 * it, so the agent cannot decide on its own that something is "only a recommendation": what a
 * decision rule calls wrong is a finding, and a finding that was dropped does not come back as a
 * recommendation.
 */
export interface Recommendation {
  /** The recommendation rule of the procedure it rests on, such as "A1". */
  rule: string;
  titleNl: string;
  observedNl: string;
  /** What to do, as a pattern to follow. */
  recommendationNl: string;
  component?: string | null;
  locations: Location[];
  evidence: string[];
}

export const CANDIDATE_RULINGS = ["finding", "noIssue", "otherCriterion", "open"] as const;

/** What the judge decided about one lead of the walk-through. */
export interface CandidateRuling {
  id: string;
  ruling: (typeof CANDIDATE_RULINGS)[number];
  reasonNl: string;
  /** With "finding": the key of the finding it became. */
  finding?: string;
  /** With "otherCriterion": the criterion it belongs to. */
  criterion?: string;
  /** Observations the ruling rests on. The verifier must give its own for every candidate it dismisses. */
  evidence?: string[];
  /** Of a candidate with `rows`: the numbers of the rows this ruling is about. Without it, all of them. */
  rows?: number[];
}

/** Something seen while judging one criterion that belongs to another: handed to that criterion's judge as a candidate. */
export interface CrossCandidate {
  criterion: string;
  page: string;
  where: string;
  evidence: string[];
  noteNl: string;
  /**
   * Only when it may belong to this criterion after all and the round cannot decide that: why. The
   * verdict then has a point "mens nodig:" and does not pass, so a person decides and no new
   * finishing round comes for it.
   */
  undecidedNl?: string;
}

/**
 * A candidate two criteria passed on to each other: each looked at it and said it belongs to the
 * other. That closes the loop. It is an outcome, not an open point: neither criterion is opened
 * for it again, and no finishing round gets it.
 */
export interface CrossLoop {
  /** The other criterion. */
  with: string;
  page: string;
  where: string;
  /** The sentence each passed it on with: first the other criterion, then this one. */
  reasons: { criterion: string; noteNl: string }[];
  /** The criteria whose round said it may belong there after all but could not decide; that round left a point "mens nodig:". */
  undecided?: string[];
}

/**
 * A finding a verifier moved to another criterion ("wrongCriterion") on which no round of that
 * criterion decided (#817). It stays a finding: where it was moved to when that criterion failed
 * anyway ("notTaken"), and where it was found when a round there passed it back or on ("passedBack").
 */
export interface FindingMove {
  /** The criterion whose judge found it. */
  from: string;
  /** The criterion its verifier moved it to. */
  to: string;
  /** Its key in the verdict of the judge that found it. */
  key: string;
  how: "notTaken" | "passedBack";
  /** Why the verifier moved it, with the passage of the procedure. */
  reasonNl: string;
  /** The verifier's own observations that showed it. */
  evidence: string[];
}

/** Measurements whose methods contradicted each other in the same way, and the closer look that settled it. */
export interface Resolution {
  observations: string[];
  by: string[];
  howNl: string;
}

export const DROP_REASONS = ["notReproduced", "wrongCriterion", "notSupported"] as const;

/** What the verifier found when it tried to reproduce one finding of the judge from a fresh page. */
export interface FindingCheck {
  key: string;
  reproduced: boolean;
  /** Observations of the verifier's own session that show the finding again. */
  evidence: string[];
  /** Required when not reproduced. */
  dropped?: (typeof DROP_REASONS)[number];
  reasonNl?: string;
  /** With "wrongCriterion": where it does belong. */
  belongsTo?: string;
  /** When reproduced with fewer places or parts than the judge named: what is left out, and why. */
  leftOutNl?: string;
}

/**
 * The account of a finding nobody checks after the round that made it: one the verifier added, or
 * any of the finishing round. A finding of the judge is seen by two agents, and dropping it takes a
 * passage of the procedure; a finding that comes later has neither unless its own round gives them.
 */
export interface UncheckedFinding {
  key: string;
  /** Observations of the round's own session that showed the finding first. */
  first: string[];
  /** Observations that showed it again, from a fresh page. */
  repeated: string[];
  /** The passage of the procedure, word for word between quotation marks, that calls this a fault, and why it fits. */
  ruleNl?: string;
  /** After "passed" or "inapplicable": what that verdict says about this place, and which own observation refutes it. */
  answersNl?: string;
}

export interface Verification {
  judgeOutcome: Outcome;
  findings: FindingCheck[];
  /** One entry per finding the verifier added itself (`V1`). */
  added?: UncheckedFinding[];
  /** After "passed", "inapplicable" or "cantTell": what was tried to bring the verdict down, and what came of it. */
  attackNl?: string;
  /** Observations of the verifier's own session made during that attempt. */
  attackEvidence?: string[];
}

export interface Verdict {
  criterion: string;
  outcome: Outcome;
  rule: string;
  summaryNl: string;
  observations: Observation[];
  findings: Finding[];
  /** Recommendations under a rule of the section "Aanbevelingen" of the procedure; next to any outcome, and they never change it. */
  recommendations?: Recommendation[];
  missingNl?: string[];
  /**
   * Only with "cantTell": nothing wrong was found, and all that is open is a limit of the
   * evaluation itself (coverage, budget, a probe). The outcome stays "cantTell" and never
   * counts as a pass; the report only shows it apart from a question that is really open.
   * `coverageNl` says what was measured.
   */
  nothingFound?: { coverageNl: string };
  /** Version 2, judge and verifier: one ruling per candidate of the walk-through for this criterion. */
  candidates?: CandidateRuling[];
  /** One ruling per document that was read, when the dossier asks for them (`documents.ruleOnEach`), whatever the outcome. */
  documentRulings?: DocumentRuling[];
  /**
   * Version 2: required for a pass that cites a measurement whose methods disagreed, and for a
   * finding that a measurement by code contradicts (#867): the observation of one's own that refutes it.
   */
  resolved?: Resolution[];
  /** Version 2: what was seen that belongs to another criterion. */
  crossCandidates?: CrossCandidate[];
  /** Version 2, verifier only. */
  verification?: Verification;
  /** Finishing round only. */
  finish?: Finish;
  /**
   * For a judge and a verifier: one entry per point "proef werkte niet:", "niet bereikbaar:" or
   * "versturen niet toegestaan:" in missingNl, with `missing` its place there counted from 1 (#318,
   * #371). The finishing round writes them in `finish.attempts`.
   */
  attempts?: { missing: number; triedNl: string; evidence: string[] }[];
}

/** What the finishing round did with one point that the verdict before it left open. */
export interface FinishedPoint {
  /** The number of the point as the task lists it, counted from 1. */
  point: number;
  settled: boolean;
  /** What was measured and where, or why the point stays open. */
  howNl: string;
  /** Observations of the finisher's own session. */
  evidence: string[];
}

/**
 * What the finishing round adds to its verdict: an account of every point that stood open, what
 * the verdict covers, every finding seen twice (the second time from a fresh page), and the
 * attempt behind every instrument that still did not work.
 */
export interface Finish {
  points: FinishedPoint[];
  /** Where was measured, with counts. */
  coverageNl: string;
  findings: UncheckedFinding[];
  /** One entry per point "proef werkte niet:", "niet bereikbaar:" or "versturen niet toegestaan:" in missingNl; `missing` is its place there, counted from 1. */
  attempts?: { missing: number; triedNl: string; evidence: string[] }[];
}

const isText = (value: unknown, minimum = 1): value is string => typeof value === "string" && value.trim().length >= minimum;

/**
 * The kinds of open point. A point in `missingNl` starts with the fixed words of its kind
 * and a colon ("veegronde mist: ..."), so the list stays a list of texts and a verdict from
 * before the kinds existed can still be read. `reader` says whose work the point is: the
 * owner of the site (something no instrument can establish, a choice, or what only shows after
 * sending in a run that may not send), the toolbox (coverage that was missing, a budget that
 * ran out, a probe that did not work), or the site itself (a part of it that did not load while
 * the rest did). Sending is the owner's choice: a run sends only after somebody declared a test
 * environment at inventory, and then an instrument measures the point. A part that was not
 * reachable is no fault of loep and no work for the owner: the evaluation is not finished, and
 * a new finishing round measures it once the part loads again. Content a page reads from an
 * origin outside the run is outside the scope: whoever ordered the evaluation chose the origins,
 * and a new run with that origin (inventory --also-origin) measures it. Such a point says what was not examined and
 * holds no outcome open: the criterion is judged on what lies within the scope (#965).
 */
export const OPEN_POINT_KINDS = [
  { prefix: "mens nodig", reader: "owner", labelNl: "geen instrument kan dit vaststellen" },
  { prefix: "keuze nodig", reader: "owner", labelNl: "vraagt een keuze" },
  { prefix: "versturen niet toegestaan", reader: "owner", labelNl: "pas te meten als het onderzoek mag versturen" },
  { prefix: "buiten de afbakening", reader: "owner", labelNl: "inhoud van een adres buiten de afbakening" },
  { prefix: "veegronde mist", reader: "toolbox", labelNl: "dekking ontbrak" },
  { prefix: "budget op", reader: "toolbox", labelNl: "de tijd voor het meten was op" },
  { prefix: "proef werkte niet", reader: "toolbox", labelNl: "een proef werkte niet" },
  { prefix: "geen geldig resultaat", reader: "toolbox", labelNl: "er kwam geen geldig oordeel" },
  { prefix: "niet bereikbaar", reader: "site", labelNl: "een deel van de site was niet bereikbaar" },
] as const;
export type OpenPointKind = (typeof OPEN_POINT_KINDS)[number];
/** The kind of a point that stays open only because the run may not send: no person is needed, a declared test environment is. */
export const NOT_SENT = "versturen niet toegestaan";
/** The kind of a point about a part of the site that did not load on repeated tries while the rest did: open until a new finishing round measures it. */
export const UNREACHABLE = "niet bereikbaar";
/** The kind of the point loep itself writes for the finishing round when an agent gave no valid verdict twice (#318). No agent writes it. */
export const NO_VALID_RESULT = "geen geldig resultaat";
/** The kind of a point that stays open because the content comes from an origin the run does not cover: a choice of the scope, no fault of loep. */
export const OUTSIDE_SCOPE = "buiten de afbakening";
/** Whether a point holds the outcome of a criterion open: every kind but content outside the scope, which is named and not judged (#965). */
export const holdsOpen = (point: string): boolean => openPoint(point).kind?.prefix !== OUTSIDE_SCOPE;
/** The kinds a new finishing round may be asked for with `tasks --again`: what an instrument can measure once it works or the part loads again. */
export const KINDS_FOR_AGAIN = ["proef werkte niet", UNREACHABLE] as const;
/**
 * The kinds of open point that stay only after a real attempt, described in `attempts` or
 * `finish.attempts`. For "versturen niet toegestaan" the attempt is a press that the guard answered
 * by holding back a request that could change something (#371): without one, nothing was sent.
 */
const KINDS_WITH_ATTEMPT: readonly string[] = ["proef werkte niet", UNREACHABLE, NOT_SENT];

/**
 * A point "niet bereikbaar" says what did not load (an address or the label of a page) and
 * when (a time of day), so the report can say it and a later round knows what to try again.
 * A point "buiten de afbakening" names the address outside the run, so whoever chose the scope
 * knows which origin a new run would need.
 */
export function unreachablePointProblems(point: string, at: string): string[] {
  const { kind, textNl } = openPoint(point);
  if (kind?.prefix === OUTSIDE_SCOPE && !/\b(?:https?|wss?):\/\/\S+/i.test(textNl)) return [`${at}: a point "${OUTSIDE_SCOPE}:" names the address outside the run that the content comes from, such as https://data.example.nl`];
  if (kind?.prefix !== UNREACHABLE) return [];
  const problems: string[] = [];
  if (!(/\bhttps?:\/\/\S+/i.test(textNl) || /\bP\d+\b/.test(textNl))) problems.push(`${at}: a point "${UNREACHABLE}:" names what did not load: the address of the page or the embedded frame, or the label of the page (P03)`);
  if (!/\b\d{1,2}[:.]\d{2}\b/.test(textNl)) problems.push(`${at}: a point "${UNREACHABLE}:" says when it did not load: the time of the first and the last try, such as "tussen 14:05 en 14:40"`);
  return problems;
}

/**
 * A point "buiten de afbakening" is about an address the run does not cover. An address that is in the
 * scope of the run and still gave nothing is a limit of the measuring or of that part of the site. Two
 * agents wrote one chat down both ways, and only one of the two kinds gets a new finishing round (#401).
 * Nor is it about an address loep held back a message or another write to (`writesHeldBack`, origins): the chat of a
 * vendor on a host of its own loads and connects, and only what it would send is held back (#965). And it is not about a
 * host the pages loaded something from (`loaded`, host names) without loep refusing it anything there (`refused`, origins):
 * what a page shows from there is part of the page.
 */
export function outsideScopePointProblems(missingNl: unknown, inScope: (url: string) => boolean, writesHeldBack: ReadonlySet<string> = new Set(), loaded: ReadonlySet<string> = new Set(), refused: ReadonlySet<string> = new Set()): string[] {
  if (!Array.isArray(missingNl)) return [];
  return missingNl.flatMap((point, position) => {
    if (typeof point !== "string" || openPoint(point).kind?.prefix !== OUTSIDE_SCOPE) return [];
    const addresses = [...point.matchAll(/\b(?:https?|wss?):\/\/[^\s)>\]"',;]+/gi)].map(([address]) => address.replace(/[.:]+$/, ""));
    const sending = addresses.find((address) => writesHeldBack.has(webOriginOf(address) ?? ""));
    if (sending !== undefined) return [`missingNl[${position}]: loep held back a message or another request that could change something to ${sending}, so what stays unseen there waits for sending, not for another scope. Write "${NOT_SENT}:" with the press that sent it in its attempts, or "proef werkte niet:" when the page sent it by itself while it loaded`];
    const outside = addresses.filter((address) => !inScope(address));
    // One such address next to a real one would take what it says off the list with it.
    const part = outside.find((address) => loaded.has(new URL(webOriginOf(address) ?? "http://-").hostname) && !refused.has(webOriginOf(address) ?? ""));
    if (part !== undefined) return [`missingNl[${position}]: the pages loaded what they show from ${part}, and loep refused nothing there: that is part of the page, so "${OUTSIDE_SCOPE}:" does not fit. Measure it, or give the point the kind of why that did not work, with its attempts`];
    const within = addresses.find((address) => inScope(address));
    if (within !== undefined && outside.length > 0) return [`missingNl[${position}]: ${within} is in the scope of this run and ${outside[0]} is not. A point "${OUTSIDE_SCOPE}:" keeps nothing open, so it is about what lies outside alone: name the page by its label (P03), and give what is missing inside the scope a point of its own, of the kind that fits`];
    if (within === undefined) return [];
    return [`missingNl[${position}]: ${within} is in the scope of this run (session start lists it under scope), so "${OUTSIDE_SCOPE}:" does not fit. Write "proef werkte niet:" when the toolbox held it back or could not reach it, and "${UNREACHABLE}:" when the part itself did not load, each with its attempts`];
  });
}

/** The origin of an address, a socket's as the http(s) origin it belongs to: a test environment is declared by that one. Null when it is no address. */
export function webOriginOf(address: string): string | null {
  try {
    return new URL(address.replace(/^ws(s?):/i, "http$1:")).origin;
  } catch {
    return null;
  }
}

/** Whether every open point is of the kind "versturen niet toegestaan": then one declaration at inventory is all the criterion waits for. */
export const waitsOnlyOnSending = (points: string[]): boolean => points.length > 0 && points.every((point) => openPoint(point).kind?.prefix === NOT_SENT);

/** The origins of the addresses a point names, in order, each once. */
export function originsNamedIn(point: string): string[] {
  const origins = [...point.matchAll(/\b(?:https?|wss?):\/\/[^\s)>\]"',;]+/gi)].map(([address]) => webOriginOf(address.replace(/[.:]+$/, "")));
  return [...new Set(origins.filter((origin): origin is string => origin !== null))];
}

/**
 * The origins named in points "versturen niet toegestaan", in the order they first appear: the
 * address an agent saw a message go to, or the address of the embedded frame it was in.
 */
export function notSentOrigins(points: string[]): string[] {
  return [...new Set(points.filter((point) => openPoint(point).kind?.prefix === NOT_SENT).flatMap(originsNamedIn))];
}

/** An open point split into its kind and its text. The kind is null for a point from before the kinds existed. */
export function openPoint(point: string): { kind: OpenPointKind | null; textNl: string } {
  const clean = point.replace(/\s+/g, " ").trim();
  const kind = OPEN_POINT_KINDS.find((entry) => clean.toLowerCase().startsWith(`${entry.prefix}:`)) ?? null;
  if (!kind) return { kind, textNl: clean };
  const text = clean.slice(kind.prefix.length + 1).trim();
  return { kind, textNl: `${text.charAt(0).toUpperCase()}${text.slice(1)}` };
}

/** A candidate another round passed on to a criterion, which no verdict of that criterion ruled on. */
export interface PassedOnPlace {
  /** Who passed it on, such as "de verifieerder van 1.4.10". */
  fromNl: string;
  page: string;
  where: string;
  /** The identifier of the candidate, such as "XV1410-01". */
  id: string;
  noteNl: string;
}

/** The open point loep writes for a candidate passed on to a criterion that nobody there ruled on. `passedOnPlace` reads it back. */
export const passedOnPointNl = (place: PassedOnPlace): string =>
  `veegronde mist: ${place.fromNl} zag op ${place.page} (${place.where}) iets dat bij dit criterium hoort, en geen verifieerder of afmaakronde heeft dat beoordeeld (${place.id}): ${place.noteNl}`;

const PASSED_ON = /^veegronde mist: (de \S+ van (\d+\.\d+\.\d+)) zag op (.+?) \((.*)\) iets dat bij dit criterium hoort, en geen verifieerder of afmaakronde heeft dat beoordeeld \((X[VA]?\d+-\d+)\): ([\s\S]*)$/;

/** The place in an open point written by `passedOnPointNl`, with the criterion it was passed on from; null for any other point. Also reads the points in evaluations written before it existed. */
export function passedOnPlace(point: string): (PassedOnPlace & { criterion: string }) | null {
  const match = PASSED_ON.exec(point.replace(/\s+/g, " ").trim());
  return match ? { fromNl: match[1]!, criterion: match[2]!, page: match[3]!, where: match[4]!, id: match[5]!, noteNl: match[6]! } : null;
}

type SendingBudget = { sent: number; max: number; left: number };

/**
 * A run that may send to one origin has no point "versturen niet toegestaan" about that origin:
 * there the agent sends and measures. The point stays only for a message that goes elsewhere,
 * and then it names the address, so the report can say which declaration would have closed it,
 * or once the budget for sending of the run is used up, and then the point says so.
 */
export function notSentPointProblems(
  missingNl: unknown,
  permission: Parameters<typeof writeOriginsOf>[0] | null,
  budgetOf: SendingBudget | ((origins: string[]) => SendingBudget | null) | null = null,
): string[] {
  if (!permission || !Array.isArray(missingNl)) return [];
  return missingNl.flatMap((point, position) => {
    if (typeof point !== "string" || openPoint(point).kind?.prefix !== NOT_SENT || notSentOrigins([point]).some((origin) => !writeOriginsOf(permission).includes(origin))) return [];
    // In a run with a budget per origin, the budget of where the point says the message goes.
    const budget = typeof budgetOf === "function" ? budgetOf(notSentOrigins([point])) : budgetOf;
    // Used up for the criterion: the whole budget, or what is left is kept for criteria that sent nothing yet.
    const usedUp = budget !== null && budget.left === 0;
    if (usedUp && SENDING_BUDGET_OUT.test(point)) return [];
    const budgetNl = budget ? ` The budget for sending of the run is ${usedUp ? `used up${budget.sent < budget.max ? " for this criterion" : ""}` : `not used up (${budget.sent} of ${budget.max} sent)`}${usedUp ? `: then the point says "${budgetOutPointNl(budget).replace(/^versturen niet toegestaan: /, "")}"` : ""}` : "";
    return [`missingNl[${position}]: this run may send to ${writeOriginsNl(permission)} (writes.allowed in the dossier), so "${NOT_SENT}:" is only for a message that goes to another origin, or for one that could not go because the budget for sending of the run is used up. Send it there and measure; or, when the message goes elsewhere, name in the point the address it goes to.${budgetNl}`];
  });
}

/** How a point "versturen niet toegestaan" says that the budget for sending of the run held the message back. */
export const SENDING_BUDGET_OUT = /budget voor versturen/i;


/** The report shows these three texts of a finding in its main part; longer than this and nobody reads them (#504). */
export const MAX_FINDING_WORDS = 50;

/** Words as a reader counts them. A piece of code between backticks is one: a finding has to quote it to the letter. */
export function wordsOf(text: string): number {
  return text.replace(/`[^`]*`/g, "code").split(/\s+/).filter(Boolean).length;
}

interface ShapeContext {
  criterion: string;
  pageLabels: string[];
  /** Why a reference is not acceptable evidence, or null when it is. */
  refProblem: (ref: string) => string | null;
}

/**
 * The rules every verdict has to meet to keep the judgment honest: the right shape,
 * findings that point somewhere, and evidence references that actually exist.
 */
function validateShape(input: unknown, context: ShapeContext): string[] {
  const problems: string[] = [];
  if (input === null || typeof input !== "object") return ["the verdict is not a JSON object"];
  const verdict = input as Partial<Verdict>;

  if (verdict.criterion !== context.criterion) problems.push(`criterion must be "${context.criterion}"`);
  if (!OUTCOMES.includes(verdict.outcome as Outcome)) problems.push(`outcome must be one of ${OUTCOMES.join(", ")}`);
  if (!isText(verdict.rule) || !/^R\d+$/.test(verdict.rule)) problems.push('rule must name the decision rule that applied, such as "R2"');
  if (!isText(verdict.summaryNl, 20)) problems.push("summaryNl is missing or too short");

  const checkEvidence = (refs: unknown, at: string): void => {
    if (!Array.isArray(refs) || refs.length === 0) {
      problems.push(`${at}: evidence must list at least one reference`);
      return;
    }
    for (const ref of refs) {
      if (typeof ref !== "string") problems.push(`${at}: evidence reference is not text`);
      else {
        const problem = context.refProblem(ref);
        if (problem) problems.push(`${at}: ${problem}`);
      }
    }
  };

  const observations = Array.isArray(verdict.observations) ? verdict.observations : [];
  if (observations.length === 0) problems.push("observations: at least one is required");
  observations.forEach((observation, index) => {
    const at = `observations[${index}]`;
    if (!isText(observation.checkedNl, 5)) problems.push(`${at}: checkedNl is missing`);
    if (!isText(observation.howNl, 5)) problems.push(`${at}: howNl is missing`);
    if (!isText(observation.observedNl, 5)) problems.push(`${at}: observedNl is missing`);
    checkEvidence(observation.evidence, at);
  });

  if (!Array.isArray(verdict.findings)) problems.push("findings is missing: list the findings, or give an empty list ([]) when there are none");
  const findings = Array.isArray(verdict.findings) ? verdict.findings : [];
  if (verdict.outcome === "failed" && findings.length === 0) problems.push('a "failed" outcome needs at least one finding');
  if (verdict.outcome !== "failed" && findings.length > 0) problems.push(`a "${verdict.outcome}" outcome cannot carry findings; use "failed", or "cantTell" if the problem cannot be pointed at`);
  findings.forEach((finding, index) => {
    const at = `findings[${index}]`;
    for (const field of ["titleNl", "observedNl", "impactNl", "fixNl", "pagesAffected"] as const) {
      if (!isText(finding[field], 3)) problems.push(`${at}: ${field} is missing`);
    }
    for (const field of ["observedNl", "impactNl", "fixNl"] as const) {
      const words = isText(finding[field]) ? wordsOf(finding[field]) : 0;
      if (words > MAX_FINDING_WORDS) problems.push(`${at}.${field}: at most ${MAX_FINDING_WORDS} words, and this one has ${words} (code between backticks counts as one). Say only what is wrong, who it hinders or what to do; how it was measured belongs in observations (a finding that something is absent names the instrument and what it did see in a few words), and what was not done in missingNl`);
    }
    if (!(SEVERITIES as readonly string[]).includes(finding.severity)) problems.push(`${at}: severity must be one of ${SEVERITIES.join(", ")}`);
    if (!["content", "design", "techniek", "leverancier"].includes(finding.owner)) problems.push(`${at}: owner must be content, design, techniek or leverancier`);
    if (!Array.isArray(finding.locations) || finding.locations.length === 0) problems.push(`${at}: at least one location is required`);
    for (const location of finding.locations ?? []) {
      if (!context.pageLabels.includes(location.page)) problems.push(`${at}: page "${location.page}" is not in the legend`);
      if (!isText(location.where, 3)) problems.push(`${at}: location.where is missing`);
    }
    checkEvidence(finding.evidence, at);
  });

  if (verdict.outcome === "cantTell") {
    const points = Array.isArray(verdict.missingNl) ? verdict.missingNl.filter((item) => isText(item, 10)) : [];
    if (points.length === 0) problems.push('a "cantTell" outcome must say in missingNl what is needed to decide');
    else if (!points.some(holdsOpen)) problems.push(`"${OUTSIDE_SCOPE}:" says what was not examined and holds no outcome open: judge the criterion on what lies within the scope of the run ("passed", "failed" or "inapplicable") and keep the point. "cantTell" is for something within the scope that could not be measured, with a point of its own kind`);
  }
  return problems;
}

/*
 * Version 2: judging with instruments.
 *
 * An agent acts and measures only through the session commands, and every statement points
 * at a recorded observation. Everything below is pure: the caller reads the observation log
 * and hands over what exists in it.
 */

/** Commands that show what is on the page without changing it. */
export const LOOK_COMMANDS = ["look", "crop", "ax", "style", "html", "find", "document"] as const;
/** Commands that read what the run stored instead of a page: their observation can be made again without a state to open. */
const STATELESS_COMMANDS = new Set<string>(["document", "cutout"]);
/** Commands that measure. `paste`, `press`, `drag`, `carry`, `swipe` and `timers` act on the page, and so can `speak`, but their answer is the measurement: whether a gesture does anything is what 2.5.1 and 2.5.7 ask first. */
export const MEASURE_COMMANDS = ["contrast", "focus", "target", "reflow", "spacing", "zoom", "order", "name", "rules", "taborder", "lang", "parse", "ocr", "motion", "timers", "paste", "press", "drag", "carry", "swipe", "media", "forced", "distinct", "speak", "voiceover"] as const;
/** Older names of a command that still work in a session. */
export const COMMAND_ALIASES: Record<string, string> = { engines: "rules", tabwalk: "taborder", source: "parse" };
export const canonicalCommand = (command: string): string => COMMAND_ALIASES[command] ?? command;
const SHOWING = new Set<string>([...LOOK_COMMANDS, ...MEASURE_COMMANDS]);
/** Every word that can follow `session` on the command line as a command in a session (an agent types it as `loep <command>`): the commands that act, look, measure and record, with their older names. */
export const SESSION_COMMANDS: string[] = [...LOOK_COMMANDS, ...MEASURE_COMMANDS, ...Object.keys(COMMAND_ALIASES), "open", "click", "key", "tab", "type", "select", "hover", "scroll", "back", "state", "replay", "status", "tools", "wait", "sheet", "dossier", "cutout"];
// "loep" is also an ordinary word, so only the word with a command behind it counts as naming one.
const NAMES_A_COMMAND = new RegExp(`\\bloep (?:${SESSION_COMMANDS.join("|")})\\b`, "i");

/** `<session>-<number>`, as the session prints it with every command. */
export const OBSERVATION_ID = /^[a-z0-9][a-z0-9_-]{0,30}-\d{4,}$/;
export const sessionOfObservation = (id: string): string => id.replace(/-\d+$/, "");

/** What validation needs to know about one recorded observation. */
export interface ObservationRef {
  command: string;
  /** The command ended in an error: it shows nothing. */
  failed: boolean;
  /** The state it was made in starts at a fresh page, so it can be played again. */
  replayable: boolean;
  /** For a measurement: whether its methods agreed. Null for a command without methods. */
  agreement: "single" | "agree" | "disagree" | null;
  /** Where the methods contradicted each other; for the rule engines each line starts with a criterion. */
  differences: string[];
  /** Every method that answered marked its own answer as known-unreliable here. Information for whoever reads the index; a flag names one specific failure and does not disqualify the observation. */
  unreliable: boolean;
  /** For a `crop`: it drew a piece of the element enlarged (`--at`). */
  piece?: true;
  /** For a command that typed into a field: the value it entered. Absent for every other command, and when the field was emptied. */
  entered?: string;
  /** How many requests that could change something the guard held back while the command ran: a method other than GET and HEAD, or a message over a socket. Absent when none. */
  writesHeldBack?: number;
  /** What this measurement by code speaks against (#867), such as a finding on 1.4.1 about two elements `distinct` set apart 3 to 1. Absent when nothing. */
  contradicts?: Contradiction[];
  /**
   * The site did not answer here, as the session itself recorded it: a navigation that failed, a status of
   * 400 or more, or a blockade of the run (an outage, a refusal or a pause). Only this backs a point
   * "niet bereikbaar"; a page that loaded does not (#916). Absent otherwise.
   */
  unanswered?: true;
  /** The instrument found nothing here (#967): what it did see. Such an outcome says nothing about what the site has. Absent when it found something. */
  empty?: EmptyOutcome;
  /** Criteria under which only QualWeb failed something here (`leadFor`): a lead, so it does not carry a finding by itself. */
  leadFor?: string[];
  /** For `taborder`: the walk ended before the page did, after this many stops. */
  cutShort?: { stops: number };
}

export type ObservationIndex = ReadonlyMap<string, ObservationRef>;

/** The part of an observation record (`observations/<session>/<nr>.json`) that the index is made of. */
export interface ObservationRecordLike {
  id: string;
  command: string;
  error: string | null;
  /** When the command began: what a pause of the site is compared with, since a verdict may be written long after it. */
  time?: string;
  state: { start: unknown } | null;
  result: unknown;
}

/** The kinds of refusal that held back a request that could change something (see `Blocked`): a method other than GET and HEAD, and a message over a socket. */
const WRITE_REFUSALS = new Set(["method", "socket"]);
/** Commands that load a page: when one fails to load, the page did not load. */
const NAVIGATIONS = new Set(["open", "replay", "goto", "back"]);
/**
 * The errors of a navigation in which the site gave no page: a connection or answer that failed, a redirect loop, a
 * time-out, a refusal of the site the run noted. Not the browser stopping a load by itself (`ERR_ABORTED`, a file that
 * downloads instead) nor loep refusing it (`ERR_BLOCKED_BY_CLIENT`), and not a wrong command or a recipe that did not play.
 */
const LOAD_FAILED = /net::ERR_(?!ABORTED\b|BLOCKED_BY_CLIENT\b)[A-Z_]+|NS_ERROR_(?!ABORT\b)[A-Z_]+|NS_BINDING_FAILED|\bTimeout \d+ms exceeded|^te laat geladen|^geen antwoord binnen|\bis niet opgevraagd: |antwoordde ook na de pauze met 429|^de navigatie is niet gelukt/;
/** The refusals of loep's own rules: what they held back says nothing about whether the site answers. */
const OWN_REFUSALS = new Set(["scope", "left-scope", "logout", "boundary"]);

/** Whether the session recorded that the site did not answer this command: see `ObservationRef.unanswered`. */
function siteDidNotAnswer(record: ObservationRecordLike): boolean {
  const { blocked, blockades } = record as { blocked?: unknown; blockades?: unknown };
  const kinds = (Array.isArray(blocked) ? blocked : []).map((entry) => (entry as { kind?: unknown } | null)?.kind);
  // A login that ran out is no site that did not answer: the task comes back after a new login.
  if (Array.isArray(blockades) && blockades.some((entry) => (entry as { reason?: unknown } | null)?.reason !== "login")) return true;
  if (kinds.includes("blockade")) return true;
  // A navigation loep stopped by its own rules, out of the scope or to a logout, failed because of loep, not of the site.
  if (record.error !== null && NAVIGATIONS.has(canonicalCommand(record.command)) && LOAD_FAILED.test(record.error) && !kinds.some((kind) => OWN_REFUSALS.has(String(kind)))) return true;
  const status = (record.result as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 400;
}

export function indexObservations(records: Iterable<ObservationRecordLike>): Map<string, ObservationRef> {
  const index = new Map<string, ObservationRef>();
  for (const record of records) {
    const result = (record.result ?? {}) as { agreement?: unknown; differences?: unknown; methods?: unknown; entered?: unknown; leadFor?: unknown };
    const methods = Array.isArray(result.methods) ? (result.methods as { knownUnreliable?: unknown }[]) : [];
    const agreement = result.agreement === "single" || result.agreement === "agree" || result.agreement === "disagree" ? result.agreement : null;
    // What the guard refused while the command ran (see `Blocked`); a record from a test may leave it out.
    const blocked = (record as { blocked?: unknown }).blocked;
    const writesHeldBack = (Array.isArray(blocked) ? blocked : []).filter((entry) => WRITE_REFUSALS.has(String((entry as { kind?: unknown } | null)?.kind))).length;
    const contradicts = observationContradictions({ command: canonicalCommand(record.command), error: record.error, result: record.result, target: (record as { target?: unknown }).target });
    const current = { command: canonicalCommand(record.command), error: record.error, result: record.result };
    const empty = emptyOutcome(current);
    const cutShort = walkCutShort(current);
    index.set(record.id, {
      command: canonicalCommand(record.command),
      failed: record.error !== null,
      replayable: record.state?.start != null || (STATELESS_COMMANDS.has(canonicalCommand(record.command)) && record.error === null),
      agreement,
      differences: Array.isArray(result.differences) ? result.differences.filter((line): line is string => typeof line === "string") : [],
      unreliable: methods.length > 0 && methods.every((method) => typeof method?.knownUnreliable === "string"),
      ...(canonicalCommand(record.command) === "type" && record.error === null && typeof result.entered === "string" && result.entered !== "" ? { entered: result.entered } : {}),
      ...(record.command === "crop" && record.error === null && (result as { at?: unknown }).at !== undefined ? { piece: true as const } : {}),
      ...(writesHeldBack > 0 ? { writesHeldBack } : {}),
      ...(contradicts.length > 0 ? { contradicts } : {}),
      ...(siteDidNotAnswer(record) ? { unanswered: true as const } : {}),
      ...(empty ? { empty } : {}),
      ...(cutShort ? { cutShort } : {}),
      ...(Array.isArray(result.leadFor) && result.leadFor.length > 0 ? { leadFor: result.leadFor.filter((entry): entry is string => typeof entry === "string") } : {}),
    });
  }
  return index;
}

interface InstrumentContext {
  /** The procedure of this criterion as the task of this round gave it. Without it, a passage a verifier or finisher quotes from it is not checked. */
  procedureText?: string;
  criterion: string;
  /** Extractor names present in the dossier; empty when the judge worked without one. */
  evidenceNames: string[];
  pageLabels: string[];
  observations: ObservationIndex;
  /** Ids of the candidates of the walk-through that name this criterion. Each needs a ruling. */
  candidateIds: string[];
  /** What the check asks more of for some of those candidates (`candidateProblems`). Without it, each only needs a ruling. */
  candidates?: Pick<Candidate, "id" | "support" | "sides" | "aspect" | "foundUnder" | "rows">[];
  /** Commands the procedure wants to see cited in a pass (`pass_observations` in its front matter). */
  passCommands: string[];
  /** Commands the procedure wants to see cited in a failure (`fail_observations`), such as the one instrument that measures every way the norm accepts (#318). Absent: none. */
  failCommands?: Record<string, string[]>;
  /** Commands whose method agreement matters for this criterion (`decisive`, or else `pass_observations`). */
  decisiveCommands: string[];
  /** The recommendation rules of the procedure ("A1", "A2"). Without them a verdict gives no recommendations. */
  recommendationRules?: string[];
  /** Whether a path that a verdict cites exists in the run. Without it, no file counts as evidence. */
  fileExists?: (ref: string) => boolean;
  /** The text of a cited observation, a dossier part or the saved copy of a page (by its label), or null when the reference has none. Without it, quotations are not checked. */
  sourceText?: (ref: string) => string | null;
  /** Hosts of the site that is evaluated, one per origin (`siteHosts`): an address in an advice is one of the site itself. Without them, addresses are not checked. */
  siteHosts?: string[];
  /** Prefixes of the custom elements a vendor makes, as given at inventory. Without them nothing is known to be someone else's, and an advice is not checked for reaching into it. */
  vendorPrefixes?: string[];
  /** Rows of the dossier that a pass has to explain one by one (`rowsToExplain`): a measurement that says something is lost. */
  explainOnPass?: { part: string; text: string }[];
  /** The rules a rule engine failed in the dossier part `engine`, on the pages and inside probed windows (`failedEngineRules`). Each needs an observation that settles it. Without them, nothing is checked. */
  engineFailures?: string[];
  /** Pages and states where the sweep could not measure what a pass rests on (`placesToMeasure`): each needs a measurement of one's own there. Without them, nothing is checked. */
  measureOnPass?: { part: string; place: string; command: string }[];
  /** The pages of the legend an observation was made on, and the pages the legend gives an address for. Without them, whether a finding or a drop was looked at on its own page is not checked. */
  pagesOf?: (ref: string) => string[];
  addressedPages?: string[];
  /** What the dossier measured by code that speaks against a finding on this criterion (`dossierContradictions`, #867). Without them, only observations are held against a finding. */
  contradictions?: DossierContradiction[];
  /**
   * Per part of the dossier, the pages on which a row says code measured something ("aard": "meting",
   * `pagesWithMeasurements`). A finding that cites such a part may show it on such a page with a
   * cutout of the sweep's screenshot, once an `open` of that page failed in the same session.
   */
  measuredPages?: Record<string, string[]>;
}

/** The rules that a rule engine failed in the dossier part `engine`, each once. */
export function failedEngineRules(evidence: Record<string, unknown>): string[] {
  const part = evidence.engine as { results?: unknown; inDialogs?: { rows?: unknown } } | undefined;
  // What failed inside a window the probe opened needs settling as much as what failed on the page.
  const rows = [part?.results, part?.inDialogs?.rows].flatMap((list) => (Array.isArray(list) ? list : []));
  return [...new Set(rows.filter((row) => row?.outcome === "failed" && typeof row.rule === "string").map((row) => row.rule as string))].sort();
}

/**
 * The rows of the dossier lists that `pass_explains` names that a pass has to explain, one per
 * text. A path runs through lists; a row whose field after the colon is false needs nothing.
 */
export function rowsToExplain(evidence: Record<string, unknown>, paths: string[]): { part: string; text: string }[] {
  const rows = new Map<string, { part: string; text: string }>();
  const spread = (values: unknown[]): unknown[] => values.flatMap((value) => (Array.isArray(value) ? value : [value]));
  for (const entry of paths) {
    const [path, field] = entry.split(":") as [string, string | undefined];
    let values: unknown[] = [evidence];
    for (const key of path.split(".")) values = spread(values).flatMap((value) => (value && typeof value === "object" && key in value ? [(value as Record<string, unknown>)[key]] : []));
    for (const row of spread(values) as Record<string, unknown>[]) {
      const text = typeof row?.text === "string" ? row.text.replace(/\s+/g, " ").trim() : "";
      if (text && !(field && row[field] === false) && !rows.has(text)) rows.set(text, { part: path, text });
    }
  }
  return [...rows.values()];
}

/**
 * Where the sweep left a gap that a pass on this criterion cannot rest on: for 1.4.4 the pages and
 * states where only the text larger failed or was not laid next to 200% zoom. A pass names each
 * place in an observation that cites a measurement of `command` of one's own. A state the sweep
 * never measured this way (`statesWithoutMeasurement`, an older or stopped sweep) is a gap the gate
 * reports for the sweep, not a place for the judge, and so is a run without this measurement at all.
 */
export function placesToMeasure(evidence: Record<string, unknown>, criterion: string): { part: string; place: string; command: string }[] {
  if (criterion !== "1.4.4") return [];
  const scaling = (evidence.zoom as { textScaling?: Record<string, unknown> } | undefined)?.textScaling;
  if (!scaling) return [];
  const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((row): row is Record<string, unknown> => row !== null && typeof row === "object") : []);
  const places = new Map<string, { part: string; place: string; command: string }>();
  const add = (part: string, place: unknown): void => {
    if (typeof place === "string" && place !== "" && !places.has(place)) places.set(place, { part, place, command: "zoom" });
  };
  for (const row of list(scaling.notMeasured)) add("zoom.textScaling.notMeasured", row.page);
  for (const row of list(scaling.statesNotMeasured)) add("zoom.textScaling.statesNotMeasured", row.state);
  for (const label of Array.isArray(scaling.notComparedWithZoom) ? scaling.notComparedWithZoom : []) add("zoom.textScaling.notComparedWithZoom", label);
  // A narrow state has no 200% of its own by design (zoomNotApplicableNl): its zoom is the reflow at 320 pixels, no place to measure.
  for (const row of list(scaling.states)) if (row.notComparedWithZoom === true && row.zoomNotApplicableNl === undefined) add("zoom.textScaling.states", row.state);
  return [...places.values()];
}

export interface JudgeContext extends InstrumentContext {
  /** The session of this attempt of the judge: when given, a finding needs an observation of that session. */
  session?: string;
}

export interface VerificationContext extends InstrumentContext {
  /** The session the verifier worked in: reproduction counts only with its own observations. */
  session: string;
  /** The verdict of the judge, already validated. */
  judge: Verdict;
  /**
   * Why a finding cannot move to this criterion as a finding, or null when it can: its judge failed it, so it gets
   * no finishing round to rule on what is passed on (#811). Without it, where a finding moves is not checked.
   */
  cannotReceive?: (criterion: string) => string | null;
}

/** An address as a page of the legend is compared: origin and path without a closing slash, and the query. Null when it is no address. */
function addressParts(url: string): { place: string; query: URLSearchParams } | null {
  try {
    const parsed = new URL(url);
    return { place: `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`, query: parsed.searchParams };
  } catch {
    return null;
  }
}

/**
 * Whether an observed address is the page of the legend at `pageUrl`: the same origin and path, and every
 * query parameter of the page with the same value. More parameters are a search or a filter on that page.
 */
function isLegendPage(observed: string, pageUrl: string): boolean {
  const [seen, page] = [addressParts(observed), addressParts(pageUrl)];
  return !!seen && !!page && seen.place === page.place && [...page.query].every(([name, value]) => seen.query.getAll(name).includes(value));
}

/** The pages of the legend that have an address. */
export const addressedPages = (legend: Record<string, unknown>): string[] => Object.entries(legend).filter(([, entry]) => typeof (entry as { url?: unknown } | null)?.url === "string").map(([label]) => label);

/** The part of an observation record that says where it was made. */
export interface PlacedRecordLike {
  command?: string;
  args?: unknown;
  state?: { start?: unknown } | null;
  page?: { url?: string } | null;
  /** The element it was about; `frame.url` when that sits in an embedded window. */
  target?: unknown;
  /** For a cutout: `from`, the picture of the run it was cut from. */
  result?: unknown;
}

/** The pages of the legend whose files hold a picture of the run: the folder of the page, or of a state opened on it. */
function pagesOfPicture(from: string, legend: Record<string, unknown>): string[] {
  const under = (dir: unknown): boolean => typeof dir === "string" && dir !== "" && from.startsWith(`${dir.replace(/\/+$/, "")}/`);
  return Object.entries(legend).flatMap(([label, entry]) => {
    const page = entry as { files?: unknown; states?: { files?: unknown; capturedOn?: unknown }[] } | null;
    if (under(page?.files)) return [label];
    const state = (Array.isArray(page?.states) ? page.states : []).find((candidate) => under(candidate?.files));
    return state ? [typeof state.capturedOn === "string" && Object.hasOwn(legend, state.capturedOn) ? state.capturedOn : label] : [];
  });
}

/**
 * The pages of the legend an observation was made on: a label it was given (`loep document D05`, `loep open P03`),
 * the address where it started or ended, or the address of the embedded window its element sits in. A cutout
 * belongs to the page whose screenshot of the sweep it was cut from, or the page a state of that picture was opened on.
 */
export function pagesOfObservation(record: PlacedRecordLike | undefined, legend: Record<string, unknown>): string[] {
  if (!record) return [];
  const from = (record.result as { from?: unknown } | null | undefined)?.from;
  if (record.command === "cutout" && typeof from === "string") return [...new Set(pagesOfPicture(from, legend))];
  const named = (Array.isArray(record.args) ? record.args : []).filter((arg): arg is string => typeof arg === "string" && Object.hasOwn(legend, arg));
  const start = record.state?.start as { url?: unknown } | undefined;
  const frame = (record.target as { frame?: { url?: unknown } } | null | undefined)?.frame;
  const urls = [start?.url, record.page?.url, frame?.url].filter((url): url is string => typeof url === "string");
  const addressed = Object.entries(legend)
    .filter(([, entry]) => {
      const url = (entry as { url?: unknown } | null)?.url;
      return typeof url === "string" && urls.some((observed) => isLegendPage(observed, url));
    })
    .map(([label]) => label);
  return [...new Set([...named, ...addressed])];
}

/** The shortest quotation of the procedure that can carry a drop on the norm: a clause, not a word. */
export const MIN_PROCEDURE_QUOTE = 25;

/** Text of a procedure or a quotation of it as it is compared: without the marks of markdown, in lower case. */
const procedureComparable = (text: string): string =>
  comparableText(text.replace(/[`*]/g, "").replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'").replace(/[\u2010-\u2015\u2212]/g, "-")).toLowerCase();

/**
 * Whether a text quotes, between quotation marks, a passage of at least `MIN_PROCEDURE_QUOTE` characters of the procedure.
 * With `naming`, the passage itself names that criterion: a sentence that places a defect there, not one about what this criterion asks.
 */
export function quotesProcedure(text: string, procedure: string, naming?: string): boolean {
  const source = procedureComparable(procedure);
  // Backticks inside a quotation are code to quotedFragments; here they are only the procedure's markdown.
  return quotedFragments(text.replace(/`/g, "")).some((fragment) => {
    const passage = procedureComparable(fragment).replace(/[.,;:]$/, "");
    return passage.length >= MIN_PROCEDURE_QUOTE && source.includes(passage) && (naming === undefined || new RegExp(`(^|[^\\d.])${naming.replaceAll(".", "\\.")}(?![\\d])`).test(passage));
  });
}

/** The outcomes each decision rule of a procedure can give, as its text names them. Empty when the text has no decision rules. */
export function decisionRuleOutcomes(procedure: string): Map<string, Outcome[]> {
  const section = procedure.split(/^## Beslisregels[ \t]*$/m)[1]?.split(/^## /m)[0] ?? "";
  return new Map(
    section
      .split(/^(?=- R\d+\. )/m)
      .filter((part) => /^- R\d+\. /.test(part))
      .map((part) => [part.match(/^- (R\d+)\. /)![1]!, OUTCOMES.filter((outcome) => part.includes(`\`${outcome}\``))]),
  );
}

/**
 * A verdict rests on a decision rule that gives its outcome. Twice, a verifier turned a pass of 2.4.5 into a
 * failure on the rule for a pass: it was not met, and no rule called what was left a fault.
 */
export function decisionRuleProblems(verdict: Partial<Verdict>, procedure: string | undefined): string[] {
  const rules = decisionRuleOutcomes(procedure ?? "");
  if (rules.size === 0 || typeof verdict.rule !== "string" || !OUTCOMES.includes(verdict.outcome as Outcome)) return [];
  const outcomes = rules.get(verdict.rule);
  if (outcomes === undefined) return [`rule: the procedure has no decision rule ${verdict.rule} (it has ${[...rules.keys()].join(", ")})`];
  if (outcomes.length === 0 || outcomes.includes(verdict.outcome as Outcome)) return [];
  const giving = [...rules].filter(([, given]) => given.includes(verdict.outcome as Outcome)).map(([rule]) => rule);
  return [
    `rule: ${verdict.rule} gives ${outcomes.map((outcome) => `"${outcome}"`).join(" or ")}, not "${verdict.outcome}". That a rule for another outcome is not met does not make it "${verdict.outcome}". ${giving.length > 0 ? `Lay every condition of ${giving.join(", ")} next to what you saw. Name the rule that holds` : "Name the rule that holds"}; when none of them holds, "${verdict.outcome}" is not the outcome`,
  ];
}

/** Whether an open point names a finding: by its key, or by a page of its places. */
const namesFinding = (point: string, key: string, pages: string[]): boolean => [key, ...pages].some((name) => new RegExp(`(^|[^\\w])${name}(?![\\w])`).test(point));

const CRITERION_ID = /^\d\.\d\.\d{1,2}$/;

function refProblem(ref: string, context: InstrumentContext): string | null {
  if (context.evidenceNames.includes(ref) || context.observations.has(ref)) return null;
  if (OBSERVATION_ID.test(ref)) return `observation "${ref}" is not in the observation log`;
  if (context.fileExists?.(ref)) return null;
  // A path inside a part ("keyboard.pages") is the part, named as the overview of dossier names it.
  const part = context.evidenceNames.filter((name) => ref.startsWith(`${name}.`)).sort((a, b) => b.length - a.length)[0];
  if (part) return `evidence "${ref}" points inside the dossier part "${part}"; name the part itself: "${part}", and say in howNl where in it you read it`;
  return `evidence "${ref}" is not an observation, not a part of the dossier (${context.evidenceNames.join(", ") || "none"}) and not an existing file in the run`;
}

/** A measurement contradicts itself for this criterion, unless every difference is about another criterion. */
function disagreesFor(ref: ObservationRef, criterion: string): boolean {
  if (ref.agreement !== "disagree") return false;
  const elsewhere = ref.differences.length > 0 && ref.differences.every((line) => /^\d\.\d\.\d{1,2}:/.test(line) && !line.startsWith(`${criterion}:`));
  return !elsewhere;
}

const QUOTE_PAIRS: [string, string][] = [["\u201c", "\u201d"], ["\u201e", "\u201d"], ["\u201e", "\u201c"], ["\u00ab", "\u00bb"], ["\u2018", "\u2019"], ['"', '"'], ["'", "'"]];
const MIN_QUOTE = 3;

/** Text as it is compared: one form for every kind of space, no invisible characters. */
export const comparableText = (text: string): string => text.normalize("NFC").replace(/[\u00ad\u200b-\u200d\ufeff]/g, "").replace(/[\s\u00a0\u2000-\u200a\u202f]+/g, " ").trim();

/**
 * The fragments a text puts between quotation marks, split where the writer left something out
 * with an ellipsis. Code is not a quotation: a span in backticks and an attribute value (`role="list"`) are skipped.
 */
export function quotedFragments(text: string): string[] {
  const plain = text.replace(/`[^`]*`/g, " ");
  const fragments: string[] = [];
  let position = 0;
  while (position < plain.length) {
    const before = plain[position - 1] ?? " ";
    const pair = QUOTE_PAIRS.filter(([open]) => plain.startsWith(open, position)).map(([, close]) => close);
    // A quotation opens after a space or a bracket; an apostrophe inside a word and an attribute value do not.
    if (pair.length === 0 || !/[\s(\[:;,>\/]/.test(before)) {
      position++;
      continue;
    }
    let end = -1;
    for (let at = position + 1; at < plain.length; at++) {
      // It closes before a space, punctuation or the end, so an apostrophe inside the quotation does not end it.
      if (pair.includes(plain[at]!) && /[\s.,;:!?)\]]/.test(plain[at + 1] ?? " ")) {
        end = at;
        break;
      }
    }
    if (end < 0) {
      position++;
      continue;
    }
    for (const part of plain.slice(position + 1, end).split(/\u2026|\.{3}/)) {
      const fragment = comparableText(part);
      if (fragment.length >= MIN_QUOTE) fragments.push(fragment);
    }
    position = end + 1;
  }
  return fragments;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decodeEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1]!.toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

/** Every text in a recorded value, as it is and as the page shows it when the text is HTML: without tags, with entities read. */
export function searchableText(value: unknown): string {
  const strings: string[] = [];
  const visit = (node: unknown): void => {
    if (typeof node === "string") strings.push(node);
    else if (Array.isArray(node)) node.forEach(visit);
    else if (node !== null && typeof node === "object") Object.values(node).forEach(visit);
  };
  visit(value);
  const raw = strings.join("\n");
  return comparableText(`${raw}\n${decodeEntities(raw.replace(/<[^>]*>/g, ""))}\n${decodeEntities(raw)}`);
}

/** Criteria whose repair changes how much room something takes: a fix for one width can break another. */
const SPACE_CRITERIA = ["1.4.4", "1.4.10", "1.4.12"];
/** Hosts an advice may point at besides the site itself: the standard it explains. */
const REFERENCE_HOSTS = /(^|\.)w3\.org$/;

const ELEMENT_NAME = /(?<![\w.#-])[a-z][a-z0-9]*(?:-[a-z0-9]+)+(?![\w-])/g;

/** The custom elements a text names that belong to the vendor, by the prefixes given at inventory. */
export function vendorElementsIn(text: string, tagPrefixes: string[]): string[] {
  const prefixes = tagPrefixes.map((prefix) => prefix.toLowerCase());
  return [...new Set([...text.toLowerCase().matchAll(ELEMENT_NAME)].map((match) => match[0]).filter((name) => prefixes.some((prefix) => name.startsWith(prefix))))];
}

/** How an advice says what the site can do itself, next to what only the vendor can change. */
export const WITHIN_REACH = /\bbinnen eigen bereik\b/i;

/**
 * What an advice names inside the shadow tree of an element of the vendor, or null. A site
 * cannot carry out such an advice: it does not write into a component it did not make. Two
 * things show it, and both need the vendor's elements to be known:
 *
 * - a selector that crosses the shadow root of such an element: "x-list >>> div";
 * - a class called after such an element ("list-item__action" for "x-list-item"), where the
 *   advice or the finding names that element: such a class exists only inside it.
 *
 * Naming a component as the thing to use, or an attribute to set on it, is neither.
 */
export function shadowPartOf(fix: string, tagPrefixes: string[], touched: string[] = []): { part: string; of: string } | null {
  for (const [, host, inner] of fix.matchAll(/([^\s`"'(]+)\s*>>>\s*([^\s`"')]+)/g)) {
    const name = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+/i.exec(host!)?.[0];
    if (name && vendorElementsIn(name, tagPrefixes).length > 0) return { part: `${host} >>> ${inner}`, of: name.toLowerCase() };
  }
  const prefixes = tagPrefixes.map((prefix) => prefix.toLowerCase()).sort((a, b) => b.length - a.length);
  const tags = [...new Set([...vendorElementsIn(fix, tagPrefixes), ...touched])];
  for (const [, name] of fix.matchAll(/\.([a-z][\w-]*)/gi)) {
    const of = tags.find((tag) => {
      const base = tag.slice(prefixes.find((prefix) => tag.startsWith(prefix))?.length ?? 0).replace(/^-/, "");
      return base.length > 0 && (name!.startsWith(`${base}__`) || name!.startsWith(`${base}--`) || (name === base && base.includes("-")));
    });
    if (of) return { part: `.${name}`, of };
  }
  return null;
}

/** Criteria whose findings depend on what was typed into a field: without the value nobody can repeat them. */
const INPUT_CRITERIA = ["3.3.1", "3.3.3", "3.3.4"];
/** As much of a long value as the command prints back. */
const ENTERED_SHOWN = 40;

/**
 * A finding about input says what was typed. "A text with spaces" cannot be repeated; the
 * value can. Checked against the observations of the type command the finding cites: each
 * value entered there has to stand in `observedNl` to the letter (the beginning of a long one).
 */
function inputProblems(finding: Partial<Finding>, at: string, context: InstrumentContext): string[] {
  if (!INPUT_CRITERIA.includes(context.criterion)) return [];
  const observed = comparableText(typeof finding.observedNl === "string" ? finding.observedNl : "");
  const problems: string[] = [];
  const told = new Set<string>();
  for (const ref of Array.isArray(finding.evidence) ? finding.evidence : []) {
    const entered = typeof ref === "string" ? context.observations.get(ref)?.entered : undefined;
    if (entered === undefined || told.has(entered)) continue;
    told.add(entered);
    const shown = comparableText(entered.slice(0, ENTERED_SHOWN));
    if (!observed.includes(shown)) problems.push(`${at}.observedNl: observation ${ref} typed "${shown}" into a field, and the finding does not say so. Name the value to the letter, and the field it went into, so that a reader can repeat it; "een tekst met spaties" is not enough`);
  }
  return problems;
}

/** Where an accessible name can come from, in the words a finding uses for it. */
const NAME_SOURCE = /aria-label|aria-labelledby|verborgen tekst|tekst voor schermlezers|\balt\b|alt-tekst|\btitle\b|plaatshouder|placeholder|<label|label-element|eigen inhoud|inhoud van de (?:link|knop)/i;

/**
 * A finding under 2.5.3 says where the name comes from, in its title, and shows the code. A title
 * like "the name of the logo link misses a letter of the text in the logo" sent an expert reader
 * to the logo, which was right; the letter was missing from hidden text next to it.
 */
function nameSourceProblems(finding: Partial<Finding>, at: string, context: InstrumentContext): string[] {
  if (context.criterion !== "2.5.3") return [];
  const problems: string[] = [];
  const title = typeof finding.titleNl === "string" ? finding.titleNl : "";
  if (!NAME_SOURCE.test(title)) problems.push(`${at}.titleNl: say in the title where the name comes from (aria-label, aria-labelledby, verborgen tekst, alt, title, plaatshouder, the label element, or the own content of the link or button), so that a reader looks in the right place: "Verborgen tekst van de logolink mist een letter uit het logo", not "Naam van de logolink mist een letter van de tekst in het logo"`);
  const observed = typeof finding.observedNl === "string" ? finding.observedNl : "";
  if (!/`[^`]*[<=][^`]*`/.test(observed)) problems.push(`${at}.observedNl: quote the code the name comes from between backticks, as \`loep html\` printed it (such as \`<span class="visually-hidden">...</span>\` or \`aria-label="..."\`), so that a reader finds the line in the source`);
  return problems;
}

/** Advice that would do harm when carried out to the letter. */
function adviceProblems(finding: Partial<Finding>, at: string, context: InstrumentContext): string[] {
  const fix = typeof finding.fixNl === "string" ? finding.fixNl : "";
  const problems: string[] = [];
  const overridden = /<(ul|ol|dl|table|h[1-6])\b[^>]*\srole\s*=/i.exec(fix);
  if (overridden) problems.push(`${at}.fixNl: the advice puts a role on <${overridden[1]!.toLowerCase()}>; that takes away what the element is (a list without items, a table without cells, a heading that is none). Keep the element and name or group it another way, such as aria-labelledby`);
  if (SPACE_CRITERIA.includes(context.criterion) && !/\b320\b/.test(fix)) problems.push(`${at}.fixNl: an advice about room names the narrowest width to measure again: say that the result must be measured at 320 pixels and at a width in between`);
  if (context.siteHosts && context.siteHosts.length > 0) {
    const own = context.siteHosts.map((host) => host.toLowerCase());
    for (const [, host] of fix.matchAll(/https?:\/\/([a-z0-9.-]+(?::\d+)?)/gi)) {
      const name = host!.toLowerCase().replace(/\.$/, "");
      if (!own.includes(name) && !REFERENCE_HOSTS.test(name)) problems.push(`${at}.fixNl: the address with "${name}" is not an address of this site; an example uses the site itself (${own.join(" or ")})`);
    }
  }
  // An advice inside someone else's shadow tree is an advice to the vendor. Kept narrow: only what is known to be the vendor's.
  if (context.vendorPrefixes && context.vendorPrefixes.length > 0 && finding.owner !== "leverancier" && !WITHIN_REACH.test(fix)) {
    const where = (Array.isArray(finding.locations) ? finding.locations : []).map((location) => (typeof location?.where === "string" ? location.where : "")).join(" ");
    const inside = shadowPartOf(fix, context.vendorPrefixes, vendorElementsIn(where, context.vendorPrefixes));
    if (inside) {
      problems.push(
        `${at}.fixNl: the advice names "${inside.part}", which lies inside the shadow tree of ${inside.of}. The site does not make that element and cannot change what is inside it. ` +
          `Either this is for the vendor (owner "leverancier"), or the advice also says what the site can do itself, in a sentence that starts with "Binnen eigen bereik:"`,
      );
    }
  }
  return problems;
}

/** Quotations in the fields a reader searches the page with, that no cited source contains literally. */
function quoteProblems(finding: Partial<Finding>, at: string, sourceText: (ref: string) => string | null): string[] {
  const pages = (Array.isArray(finding.locations) ? finding.locations : []).map((location) => location?.page);
  const refs = [...(Array.isArray(finding.evidence) ? finding.evidence : []), ...pages].filter((ref): ref is string => typeof ref === "string");
  let sources: string | null = null;
  const problems: string[] = [];
  const locations = Array.isArray(finding.locations) ? finding.locations : [];
  const quoting: [string, unknown][] = [["titleNl", finding.titleNl], ["observedNl", finding.observedNl], ...locations.map((location, position): [string, unknown] => [`locations[${position}].where`, location?.where])];
  // The heading and the text of a location are page text as a whole, with or without quotation marks.
  const literal: [string, unknown][] = locations.flatMap((location, position): [string, unknown][] => [[`locations[${position}].heading`, location?.heading], [`locations[${position}].text`, location?.text]]);
  const fields: [string, string[]][] = [
    ...quoting.map(([field, text]): [string, string[]] => [field, typeof text === "string" ? quotedFragments(text) : []]),
    ...literal.map(([field, text]): [string, string[]] => [field, typeof text === "string" ? text.split(/\u2026|\.{3}/).map(comparableText).filter((part) => part.length > 0) : []]),
  ];
  for (const [field, fragments] of fields) {
    for (const fragment of fragments) {
      sources ??= refs.map((ref) => sourceText(ref) ?? "").join("\n");
      if (!sources.includes(fragment)) problems.push(`${at}.${field}: the quoted text "${fragment}" is not found literally in an observation or dossier part this finding cites, nor in the saved copy of a page it names; copy the text exactly from the observation and cite that observation, mark what you leave out with "...", or drop the quotation marks if it is not text of the page`);
    }
  }
  return problems;
}

const normalisePlace = (text: string): string => text.toLowerCase().replace(/\s+/g, " ").trim();

/** The places a finding or a recommendation points at: its component, and each page with its spot. */
export function placesOf(item: { component?: string | null; locations?: Location[] }): string[] {
  const places = (Array.isArray(item.locations) ? item.locations : []).filter((location) => typeof location?.where === "string").map((location) => `${location.page} ${normalisePlace(location.where)}`);
  return typeof item.component === "string" && item.component.trim() ? [`component ${normalisePlace(item.component)}`, ...places] : places;
}

/**
 * A recommendation comes only from the procedure: a rule of its section "Aanbevelingen", an
 * observation that shows it, and a place a reader can find. It never stands where this verdict has a finding:
 * one place is either wrong or open to improvement, not both.
 */
function recommendationProblems(verdict: Partial<Verdict>, context: InstrumentContext, showsOwn: (ref: string) => boolean, whose: string): string[] {
  const recommendations = verdict.recommendations;
  if (recommendations === undefined) return [];
  if (!Array.isArray(recommendations)) return ["recommendations must be a list"];
  const rules = context.recommendationRules ?? [];
  if (recommendations.length > 0 && rules.length === 0) return ["recommendations: the procedure of this criterion has no section \"Aanbevelingen\", so this verdict gives no recommendations. Something that is wrong is a finding; something that is not wrong needs no entry"];
  const findingPlaces = new Set((Array.isArray(verdict.findings) ? verdict.findings : []).flatMap(placesOf));
  const problems: string[] = [];
  recommendations.forEach((entry, position) => {
    const at = `recommendations[${position}]`;
    if (!rules.includes(entry?.rule)) problems.push(`${at}: rule must be a recommendation rule of the procedure (${rules.join(", ")}); a recommendation for which the procedure has no rule is not given`);
    for (const field of ["titleNl", "observedNl", "recommendationNl"] as const) if (!isText(entry?.[field], 10)) problems.push(`${at}: ${field} is missing`);
    const locations = Array.isArray(entry?.locations) ? entry.locations : [];
    if (locations.length === 0) problems.push(`${at}: at least one location is required`);
    locations.forEach((location, place) => {
      if (!context.pageLabels.includes(location?.page)) problems.push(`${at}.locations[${place}]: page "${location?.page}" is not in the legend`);
      if (!isText(location?.where, 3)) problems.push(`${at}.locations[${place}]: where is missing`);
      if (!(location?.wholePage === true || isText(location?.heading, 2) || isText(location?.text, 2))) problems.push(`${at}.locations[${place}]: give "heading" or "text" as the page has it, so a reader finds the place without the selector`);
    });
    const refs = Array.isArray(entry?.evidence) ? entry.evidence.filter((ref): ref is string => typeof ref === "string") : [];
    if (!refs.some(showsOwn)) problems.push(`${at}: a recommendation needs at least one observation${whose} of a look or measure command that shows it`);
    for (const ref of refs) {
      const problem = refProblem(ref, context);
      if (problem) problems.push(`${at}: ${problem}`);
    }
    if (context.sourceText) problems.push(...quoteProblems(entry as unknown as Partial<Finding>, at, context.sourceText));
    const shared = placesOf(entry).find((place) => findingPlaces.has(place));
    if (shared) problems.push(`${at}: this verdict has a finding at the same place (${shared}). A place that is wrong gets a finding and no recommendation; a recommendation is only for what no decision rule calls wrong`);
  });
  return problems;
}

/**
 * A finding rests on what the agent saw itself at its place (#871): a row of the dossier, above all
 * one with "aard": "kandidaat", is a lead and never carries a finding alone. So among the
 * observations that show it, at least one was made on a page of its locations (in a state of that
 * page, or in a document by its label). A finding on pages the legend gives no address for is not
 * held to this, nor a check without the pages of the observations.
 */
function placeProblems(finding: Partial<Finding>, at: string, refs: string[], context: InstrumentContext, showsOwn: (ref: string) => boolean, whose: string, onMeasurement: boolean): string[] {
  if (!context.pagesOf) return [];
  const pages = [...new Set((Array.isArray(finding.locations) ? finding.locations : []).map((location) => location?.page).filter((page): page is string => typeof page === "string"))];
  if (!pages.some((page) => context.addressedPages?.includes(page))) return [];
  if (refs.some((ref) => showsOwn(ref) && context.pagesOf!(ref).some((page) => pages.includes(page)))) return [];
  return [
    `${at}: a finding rests on what you saw yourself at its place, never on a row of the dossier alone: a row with "aard": "kandidaat" is a lead, not a defect. Cite in its evidence an observation${whose} of a look or measure command made on ${pages.join(" or ")} (a page of its locations, or a state opened there) that shows the defect${onMeasurement ? ", or a cutout of the sweep's screenshot of that page (cutout pages/<page>/...) after an open of that page failed in your session" : ""}. When you cannot make one, it is no finding: a lead you looked at and saw nothing wrong with is "noIssue"; what you could not look at is "open", with a point "niet bereikbaar:" (the page no longer loads) or "proef werkte niet:" (the instrument failed) in missingNl. A row with "aard": "meting" is never set aside as "noIssue" without an observation of your own`,
  ];
}

/**
 * A finding that a measurement by code contradicts stands only with an observation of one's own
 * that refutes it (#867), named in `resolved`: the measurement in `observations` (its number, or
 * the part of the dossier), the refuting observation in `by`. A measurement counts when the finding
 * cites it, when an observation ruled for the finding cites it, or when it was made in this session
 * (or, for a verifier, in the session of the judge) on an element at a place of the finding.
 */
function contradictionProblems(verdict: Partial<Verdict>, finding: Partial<Finding>, at: string, refs: string[], context: InstrumentContext, ownSession: string | null, whose: string): string[] {
  const index = context.observations;
  const locations = Array.isArray(finding.locations) ? finding.locations : [];
  const ruledFor = (Array.isArray(verdict.observations) ? verdict.observations : []).filter((observation) => observation?.ruling === "finding" && observation.finding === finding.key).flatMap((observation) => (Array.isArray(observation.evidence) ? observation.evidence : []));
  const cited = new Set([...refs, ...ruledFor.filter((ref): ref is string => typeof ref === "string")]);
  const judge = (context as Partial<VerificationContext>).judge;
  const judgeSessions = judge
    ? [...(judge.observations ?? []), ...(judge.findings ?? [])]
        .flatMap((entry) => (Array.isArray(entry?.evidence) ? entry.evidence : []))
        .filter((ref): ref is string => typeof ref === "string" && OBSERVATION_ID.test(ref))
        .map(sessionOfObservation)
    : [];
  const sessions = new Set([...(ownSession === null ? [] : [ownSession]), ...judgeSessions]);
  const against: { ref: string; textNl: string }[] = [];
  for (const [id, observation] of index) {
    for (const contradiction of observation.contradicts ?? []) {
      if (contradiction.criterion !== context.criterion || observation.failed) continue;
      if (cited.has(id) || (sessions.has(sessionOfObservation(id)) && aboutPlace(contradiction, locations))) against.push({ ref: id, textNl: contradiction.textNl });
    }
  }
  for (const contradiction of context.contradictions ?? []) {
    if (contradiction.criterion === context.criterion && aboutPlace(contradiction, locations)) against.push({ ref: contradiction.part, textNl: contradiction.textNl });
  }
  const resolved = Array.isArray(verdict.resolved) ? verdict.resolved : [];
  const own = (ref: unknown): ref is string => typeof ref === "string" && (ownSession === null || sessionOfObservation(ref) === ownSession);
  // What refutes a measurement is a look or another measurement, not the same measurement again.
  const refutes = (ref: unknown): boolean => {
    const observation = typeof ref === "string" ? index.get(ref) : undefined;
    return own(ref) && !!observation && SHOWING.has(observation.command) && !observation.failed && !(observation.contradicts ?? []).some((contradiction) => contradiction.criterion === context.criterion);
  };
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const { ref, textNl } of against) {
    if (seen.has(ref)) continue;
    seen.add(ref);
    const entry = resolved.find((candidate) => Array.isArray(candidate?.observations) && candidate.observations.includes(ref));
    // What refutes a measurement is another kind of observation: a crop, a look in another kind of vision, not the same command again.
    const measuredBy = index.get(ref)?.command;
    if (entry && isText(entry.howNl, 10) && Array.isArray(entry.by) && entry.by.some((by) => by !== ref && refutes(by) && index.get(by)!.command !== measuredBy)) continue;
    problems.push(
      `${at}: a measurement by code speaks against this finding: ${textNl} (${ref}). The finding stands only when an observation${whose} refutes that measurement: add an entry to "resolved" with "${ref}" in observations, that observation in "by" (another command than the measurement, such as a crop or a look with --vision achromatopsia, not the same command again) and in howNl what it shows that the measurement missed. Without one, it is no finding: drop it, or rule what you saw "noIssue"`,
    );
  }
  return problems;
}

/** Commands that see a link that only shows on focus, wherever it stands in the page: for 2.4.1 a look does not (#967). */
const SEES_HIDDEN_LINKS = new Set(["find", "html", "ax", "name", "parse", "document"]);

/**
 * A finding may not rest on what an instrument did not see (#967): at least one of the observations
 * that show it has an outcome of its own. For 2.4.1 a walk with Tab that was cut short, or a look, does
 * not show that there is no skip link either: it may come later, and shows only on focus.
 * `showing`: the observations of the finding that count as showing it.
 */
function absenceProblems(at: string, showing: string[], context: InstrumentContext, whose: string): string[] {
  const problems: string[] = [];
  const entries = showing.map((ref) => ({ ref, entry: context.observations.get(ref)! }));
  const nothingFor = (empty: EmptyOutcome | undefined): boolean => empty !== undefined && (empty.onlyFor?.includes(context.criterion) ?? true);
  if (entries.every(({ entry }) => nothingFor(entry.empty))) {
    const saw = entries.map(({ ref, entry }) => `${ref}: ${entry.empty!.sawNl}`).join("; ");
    problems.push(
      `${at}: this finding rests only on instruments that found nothing (${saw}). That an instrument did not see something does not show that the site does not have it. Look at the place yourself (look or crop, and read the picture) and cite that observation${whose}; say in observedNl which instrument you used and what it did see. When you cannot look, it is no finding but "open", with the point in missingNl`,
    );
  }
  if (context.criterion === "2.4.1" && !entries.some(({ entry }) => SEES_HIDDEN_LINKS.has(entry.command) || (entry.command === "taborder" && !entry.cutShort))) {
    const walks = entries.filter(({ entry }) => entry.cutShort).map(({ ref, entry }) => `${ref} stopped after ${entry.cutShort!.stops} stops`);
    problems.push(
      `${at}: nothing cited here can show whether the page has a skip link${walks.length > 0 ? ` (${walks.join("; ")})` : ""}. A skip link may come after the first stops and is often visible only on focus, and one that comes later counts too. Cite an observation${whose} that sees every link of the page: "find css:a[href^='#']", or a taborder that ran to the end (--max 120)`,
    );
  }
  return problems;
}

/**
 * The rules that tie a verdict to the observation log.
 * `ownSession`: when given, only observations of that session count as showing a finding.
 */
function instrumentRules(verdict: Partial<Verdict>, context: InstrumentContext, ownSession: string | null, role: "judge" | "verifier" | "finisher" = ownSession !== null ? "verifier" : "judge"): string[] {
  // The verifier keeps the keys of the judge next to its own; the finisher writes a verdict of its own, like a judge.
  const verifier = role === "verifier";
  // Who comes after a judge dismisses a candidate only with an observation of its own.
  const second = role !== "judge";
  const problems: string[] = [];
  const index = context.observations;
  const shows = (ref: string): boolean => {
    const observation = index.get(ref);
    return !!observation && SHOWING.has(observation.command) && !observation.failed;
  };
  const own = (ref: string): boolean => ownSession === null || sessionOfObservation(ref) === ownSession;
  const whose = ownSession === null ? "" : ` of session "${ownSession}"`;

  const findings = Array.isArray(verdict.findings) ? verdict.findings : [];
  const keyPattern = verifier ? /^[FV]\d+$/ : /^F\d+$/;
  const keys = new Set<string>();
  findings.forEach((finding, position) => {
    const at = `findings[${position}]`;
    if (typeof finding.key !== "string" || !keyPattern.test(finding.key)) problems.push(`${at}: key must be ${!verifier ? '"F1", "F2", ...' : 'the key of the judge ("F1") or a new one ("V1")'}`);
    else if (keys.has(finding.key)) problems.push(`${at}: key "${finding.key}" is used twice`);
    else keys.add(finding.key);
    const refs = Array.isArray(finding.evidence) ? finding.evidence.filter((ref): ref is string => typeof ref === "string") : [];
    // A measurement of the sweep may be shown in its own screenshot, cut out, when the page no longer loads (#871).
    // Only on a page of the finding where a cited row measured it, and only after the page failed to open in this session.
    const findingPages = (Array.isArray(finding.locations) ? finding.locations : []).map((location) => location?.page).filter((page): page is string => typeof page === "string");
    const measuredHere = findingPages.filter((page) => refs.some((ref) => context.measuredPages?.[ref]?.includes(page)));
    const unreachable = context.pagesOf ? measuredHere.filter((page) => [...index].some(([id, entry]) => entry.command === "open" && entry.failed && own(id) && context.pagesOf!(id).includes(page))) : [];
    const onMeasurement = measuredHere.length > 0;
    const showsHere = (ref: string): boolean =>
      (shows(ref) && own(ref) && index.get(ref)!.replayable) || (unreachable.length > 0 && own(ref) && index.get(ref)?.command === "cutout" && !index.get(ref)!.failed && context.pagesOf!(ref).some((page) => unreachable.includes(page)));
    if (!refs.some(showsHere)) {
      problems.push(`${at}: a finding needs at least one observation${whose} of a look or measure command (${[...SHOWING].join(", ")}) that succeeded and was made in a state that starts with "open"${onMeasurement ? ", or, when an open of that page failed in your session, a cutout of the sweep's screenshot of the page where the row measured it" : ""}. When you cannot make one, it is no finding: what you could not look at is "open", with a point "niet bereikbaar:" (the page no longer loads) or "proef werkte niet:" (the instrument failed) in missingNl`);
    } else {
      problems.push(...placeProblems(finding, at, refs, context, showsHere, whose, onMeasurement));
      problems.push(...absenceProblems(at, refs.filter(showsHere), context, whose));
      if (refs.filter(showsHere).every((ref) => index.get(ref)!.leadFor?.includes(context.criterion))) problems.push(`${at}: under ${context.criterion} only QualWeb fails something in ${refs.filter(showsHere).join(", ")}, and that is a lead and no evidence. Cite a look or another measurement${whose} on the place that shows the defect; when that shows nothing wrong, it is no finding`);
    }
    problems.push(...contradictionProblems(verdict, finding, at, refs, context, ownSession, whose));
    (Array.isArray(finding.locations) ? finding.locations : []).forEach((location, place) => {
      if (location?.wholePage === true || isText(location?.heading, 2) || isText(location?.text, 2)) return;
      problems.push(`${at}.locations[${place}]: a reader must be able to find the place without the selector; give "heading" (the nearest heading above, as the page has it) or "text" (the link text, the label or the sentence around it, as the page has it), which a command on the element prints under "place"; only for something about the page as a whole (its title, its language) set "wholePage": true`);
    });
    if (context.sourceText) problems.push(...quoteProblems(finding, at, context.sourceText));
    problems.push(...adviceProblems(finding, at, context));
    problems.push(...inputProblems(finding, at, context));
    problems.push(...nameSourceProblems(finding, at, context));
  });

  problems.push(...recommendationProblems(verdict, context, (ref) => shows(ref) && own(ref), whose));

  // Every open point says of what kind it is, and is written for a reader who does not know the toolbox.
  (Array.isArray(verdict.missingNl) ? verdict.missingNl : []).forEach((point, position) => {
    const at = `missingNl[${position}]`;
    if (typeof point !== "string") return void problems.push(`${at}: an open point is text`);
    const { kind, textNl } = openPoint(point);
    if (!kind) problems.push(`${at}: an open point starts with its kind and a colon: ${OPEN_POINT_KINDS.map((entry) => `"${entry.prefix}:" (${entry.labelNl})`).join(", ")}`);
    else if (kind.prefix === NO_VALID_RESULT) problems.push(`${at}: "${NO_VALID_RESULT}:" is written by loep when an agent gave no valid verdict twice, not by an agent: name the kind of what is open, such as "proef werkte niet:" with your attempt`);
    else if (!isText(textNl, 10)) problems.push(`${at}: say after "${kind.prefix}:" what is open and where`);
    else problems.push(...unreachablePointProblems(point, at));
    const said: string[] = [];
    if (textNl.split(/[\s,;()]+/).some((word) => index.has(word.replace(/[.:]+$/, "")))) said.push("the number of an observation (cite it in the evidence of an observation with ruling \"open\")");
    if (NAMES_A_COMMAND.test(textNl)) said.push("the name of a command");
    if (/\bR\d+\b/.test(textNl)) said.push("the number of a decision rule");
    if (/\b(ik|wij|mij|mijn)\b/i.test(textNl)) said.push("\"ik\" or \"wij\" (write in the third person)");
    if (said.length > 0) problems.push(`${at}: an open point is written for the owner of the site, in plain words; leave out ${said.join(", ")}`);
  });

  // Every observation says what follows from it. A defect that is only described reaches no work list.
  const hasOpenPoint = Array.isArray(verdict.missingNl) && verdict.missingNl.some((item) => isText(item, 10) && holdsOpen(item));
  (Array.isArray(verdict.observations) ? verdict.observations : []).forEach((observation, position) => {
    const at = `observations[${position}]`;
    if (!CANDIDATE_RULINGS.includes(observation.ruling as (typeof CANDIDATE_RULINGS)[number])) problems.push(`${at}: ruling says what follows from what was seen: "noIssue" (nothing wrong), "finding" (with the key of the finding in "finding"), "open" (with the point in missingNl) or "otherCriterion" (with an entry in crossCandidates)`);
    else if (observation.ruling === "finding" && !(typeof observation.finding === "string" && keys.has(observation.finding))) problems.push(`${at}: ruling "finding" names the key of a finding in this verdict; something that is wrong and gets no finding is "open", with the point in missingNl`);
    else if (observation.ruling === "open" && !hasOpenPoint) problems.push(`${at}: ruling "open" needs the point in missingNl, with the place, so it reaches the work list; a point "${OUTSIDE_SCOPE}:" leaves nothing open and needs no such observation`);
    else if (observation.ruling === "otherCriterion" && !(Array.isArray(verdict.crossCandidates) && verdict.crossCandidates.length > 0)) problems.push(`${at}: ruling "otherCriterion" needs an entry in crossCandidates, so the judge of that criterion sees it`);
  });

  problems.push(...engineRuleProblems(verdict, context, (ref) => shows(ref) && own(ref), whose));

  const cited = (Array.isArray(verdict.observations) ? verdict.observations : []).flatMap((observation) => (Array.isArray(observation.evidence) ? observation.evidence : [])).filter((ref): ref is string => typeof ref === "string");
  // A failure that rests on one way of measuring, where the norm accepts any way that works, is not one: it cites the instrument that measured them all (#318).
  const failNeeds = verdict.outcome === "failed" && typeof verdict.rule === "string" ? (context.failCommands?.[verdict.rule] ?? []) : [];
  if (failNeeds.length > 0) {
    // Per finding, and of one's own session: a zoom of another session, another place or a place found in order does not carry this finding (#361).
    (Array.isArray(verdict.findings) ? verdict.findings : []).forEach((finding, position) => {
      const refs = (Array.isArray(finding?.evidence) ? finding.evidence : []).filter((ref): ref is string => typeof ref === "string" && shows(ref) && own(ref));
      for (const command of failNeeds) {
        if (!refs.some((ref) => index.get(ref)!.command === canonicalCommand(command))) problems.push(`findings[${position}]: a "failed" outcome on ${verdict.rule} for this criterion needs, in the evidence of every finding, an observation of your own session of "${command}" at that place: the norm accepts more than one way, and "${command}" measures each of them (fail_observations of the procedure)`);
      }
    });
  }
  if (verdict.outcome === "passed") {
    const shown = cited.filter(shows);
    if (shown.length === 0) problems.push('a "passed" outcome needs at least one observation of a look or measure command among its observations; a pass that rests on the dossier alone is not checked against the site');
    for (const command of context.passCommands) {
      if (!shown.some((ref) => index.get(ref)!.command === canonicalCommand(command))) problems.push(`a "passed" outcome for this criterion must cite an observation of "${command}" (the procedure asks for it under "Bewijs bij goedkeuring")`);
    }
    // A measurement that says something is lost is passed only with a look of one's own at that place.
    const explained = (Array.isArray(verdict.observations) ? verdict.observations : []).filter((observation) => observation.ruling === "noIssue" && (Array.isArray(observation.evidence) ? observation.evidence : []).some((ref) => typeof ref === "string" && shows(ref) && own(ref)));
    const said = explained.map((observation) => `${observation.checkedNl ?? ""} ${observation.observedNl ?? ""}`.replace(/\s+/g, " ").toLowerCase());
    for (const row of context.explainOnPass ?? []) {
      const quoted = row.text.slice(0, 30).toLowerCase();
      if (!said.some((text) => text.includes(quoted))) problems.push(`${row.part} measures a loss at "${row.text}"; a "passed" outcome needs an observation with ruling "noIssue" that names this text and cites a look or measure observation${whose} showing that nothing is lost there, as the procedure says when that holds. Otherwise it is a finding`);
    }
    // Where the sweep could not measure, a pass rests on a measurement of one's own at that place.
    for (const gap of context.measureOnPass ?? []) {
      const measuredThere = (Array.isArray(verdict.observations) ? verdict.observations : []).some(
        (observation) =>
          observation.ruling === "noIssue" &&
          (Array.isArray(observation.evidence) ? observation.evidence : []).some((ref) => typeof ref === "string" && shows(ref) && own(ref) && index.get(ref)!.command === canonicalCommand(gap.command)) &&
          new RegExp(`(?<![\\w-])${gap.place.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "i").test(`${observation.checkedNl ?? ""} ${observation.observedNl ?? ""}`),
      );
      if (!measuredThere) problems.push(`${gap.part} names "${gap.place}": the sweep did not measure only the text larger there, or did not lay it next to 200% zoom. A "passed" outcome needs an observation with ruling "noIssue" that names "${gap.place}" and cites a "${gap.command}" observation${whose} made there (N8). That observation counts also when only the text larger failed in it: then the pass rests on 200% zoom alone`);
    }
  }
  if (verdict.outcome === "passed" || verdict.outcome === "inapplicable") {
    const resolved = Array.isArray(verdict.resolved) ? verdict.resolved : [];
    const decisive = new Set(context.decisiveCommands.map(canonicalCommand));
    for (const ref of new Set(cited)) {
      const observation = index.get(ref);
      if (!observation || !decisive.has(observation.command) || !disagreesFor(observation, context.criterion)) continue;
      const resolution = resolved.find((entry) => Array.isArray(entry.observations) && entry.observations.includes(ref));
      const settled = resolution && isText(resolution.howNl, 10) && Array.isArray(resolution.by) && resolution.by.some((by) => !resolution.observations.includes(by) && shows(by) && !disagreesFor(index.get(by)!, context.criterion));
      if (!settled) problems.push(`observation "${ref}" has methods that disagree; a "${verdict.outcome}" outcome may only cite it with an entry in "resolved" that names a closer look or another measurement that settles it, otherwise the outcome is "cantTell" with the disagreement in missingNl`);
    }
  }

  const rulings = Array.isArray(verdict.candidates) ? verdict.candidates : [];
  // What is said to belong elsewhere gets there only through crossCandidates: that is what other criteria are given.
  const passesOn = (criterion: string): boolean => (Array.isArray(verdict.crossCandidates) ? verdict.crossCandidates : []).some((cross) => cross?.criterion === criterion);
  const ruled = new Set<string>();
  rulings.forEach((ruling, position) => {
    const at = `candidates[${position}]`;
    if (!context.candidateIds.includes(ruling.id)) problems.push(`${at}: "${ruling.id}" is not a candidate for this criterion`);
    // A candidate with rows may have a ruling per part of them; `rowProblems` holds those to each row once.
    else if (ruled.has(ruling.id) && !rowsOf(context, ruling.id)) problems.push(`${at}: candidate "${ruling.id}" has two rulings`);
    ruled.add(ruling.id);
    if (!CANDIDATE_RULINGS.includes(ruling.ruling)) problems.push(`${at}: ruling must be one of ${CANDIDATE_RULINGS.join(", ")}`);
    if (!isText(ruling.reasonNl, 10)) problems.push(`${at}: reasonNl is missing`);
    if (ruling.ruling === "finding" && !(typeof ruling.finding === "string" && keys.has(ruling.finding))) problems.push(`${at}: a candidate that became a finding names the key of that finding`);
    if (ruling.ruling === "otherCriterion" && !(typeof ruling.criterion === "string" && CRITERION_ID.test(ruling.criterion) && ruling.criterion !== context.criterion)) problems.push(`${at}: a candidate for another criterion names that criterion`);
    else if (ruling.ruling === "otherCriterion" && !passesOn(ruling.criterion!)) problems.push(`${at}: a candidate for criterion ${ruling.criterion} reaches that criterion only through an entry for it in crossCandidates (page, place, an observation and one sentence); a ruling alone reaches nobody`);
    if (ruling.ruling === "open" && (verdict.outcome === "passed" || verdict.outcome === "inapplicable")) problems.push(`${at}: a "${verdict.outcome}" outcome cannot leave a candidate open`);
  });
  for (const id of context.candidateIds) if (!ruled.has(id)) problems.push(`candidates: candidate "${id}" has no ruling`);
  problems.push(...rowProblems(rulings, context), ...candidateProblems(verdict, context, (ref) => shows(ref) && own(ref), !second));
  if (second) {
    rulings.forEach((ruling, position) => {
      if (ruling.ruling === "noIssue" && !(Array.isArray(ruling.evidence) && ruling.evidence.some((ref) => shows(ref) && own(ref)))) {
        problems.push(`candidates[${position}]: dismissing a candidate is a small pass; "noIssue" needs a look or measure observation${whose} in evidence, otherwise the ruling is "open" with the candidate in missingNl`);
      }
    });
  }

  // "No deviation found, not fully measured" may be said only when nothing points the other way and no point asks for a person.
  if (verdict.nothingFound !== undefined) {
    const points = (Array.isArray(verdict.missingNl) ? verdict.missingNl : []).filter((point): point is string => typeof point === "string" && holdsOpen(point)).map(openPoint);
    if (verdict.outcome !== "cantTell") problems.push(`nothingFound belongs to a "cantTell" outcome only; with "${String(verdict.outcome)}" leave it out`);
    if (!isText(verdict.nothingFound?.coverageNl, 20)) problems.push('nothingFound.coverageNl: say what was measured, with counts, such as "gemeten op 9 van 29 pagina\'s en in 4 van 12 toestanden; geen verschil gevonden"');
    if (!cited.some(shows)) problems.push("nothingFound needs at least one observation of a look or measure command among the observations: nothing was found only where somebody looked");
    if (rulings.some((ruling) => ruling.ruling === "open")) problems.push("nothingFound cannot stand next to a candidate that is left open");
    if (points.length === 0 || points.some((point) => !point.kind || point.kind.reader === "owner")) problems.push(`nothingFound is only for a verdict whose open points are all of the kinds ${OPEN_POINT_KINDS.filter((kind) => kind.reader !== "owner").map((kind) => `"${kind.prefix}:"`).join(", ")}; with a point a person has to look into the outcome is a plain "cantTell", so leave nothingFound out`);
  }

  (Array.isArray(verdict.crossCandidates) ? verdict.crossCandidates : []).forEach((cross, position) => {
    const at = `crossCandidates[${position}]`;
    if (!(typeof cross.criterion === "string" && CRITERION_ID.test(cross.criterion) && cross.criterion !== context.criterion)) problems.push(`${at}: criterion must be another criterion than this one`);
    if (!context.pageLabels.includes(cross.page)) problems.push(`${at}: page "${cross.page}" is not in the legend`);
    if (!isText(cross.where, 3)) problems.push(`${at}: where is missing`);
    if (!isText(cross.noteNl, 10)) problems.push(`${at}: noteNl is missing`);
    else if (cross.noteNl.trim().split(/\s+/).length > MAX_CANDIDATE_WORDS) problems.push(`${at}: noteNl is one sentence of at most ${MAX_CANDIDATE_WORDS} words`);
    if (!(Array.isArray(cross.evidence) && cross.evidence.some((ref) => shows(ref) && own(ref)))) problems.push(`${at}: needs at least one look or measure observation${whose} that shows it`);
    if (cross.undecidedNl !== undefined) {
      const asksPerson = (Array.isArray(verdict.missingNl) ? verdict.missingNl : []).some((point) => typeof point === "string" && openPoint(point).kind?.prefix === "mens nodig");
      if (!isText(cross.undecidedNl, 10)) problems.push(`${at}: undecidedNl says in one sentence why it may belong to this criterion after all; leave it out when it does not`);
      else if (!asksPerson || verdict.outcome === "passed" || verdict.outcome === "inapplicable") problems.push(`${at}: what may belong to this criterion after all but cannot be decided is for a person: a point "mens nodig:" in missingNl, and no "passed" or "inapplicable" outcome`);
    }
  });
  return problems;
}

/**
 * Every rule a rule engine failed in the dossier is settled in an observation that names it in
 * `engineRules` (#239): a finding, a candidate passed on, an open point, or "noIssue" with a look
 * or measure observation of one's own that shows why the report does not hold here. One entry per
 * rule and kind of element, not per element.
 */
function engineRuleProblems(verdict: Partial<Verdict>, context: InstrumentContext, showsOwn: (ref: string) => boolean, whose: string): string[] {
  const failed = context.engineFailures;
  if (!failed) return [];
  const problems: string[] = [];
  const settled = new Set<string>();
  (Array.isArray(verdict.observations) ? verdict.observations : []).forEach((observation, position) => {
    if (observation.engineRules === undefined) return;
    const at = `observations[${position}].engineRules`;
    if (!Array.isArray(observation.engineRules) || observation.engineRules.some((rule) => typeof rule !== "string")) return void problems.push(`${at}: a list of rule names, such as ["aria-roles"]`);
    for (const rule of observation.engineRules) {
      if (!failed.includes(rule)) problems.push(`${at}: "${rule}" is not a rule an engine failed in the dossier part engine${failed.length > 0 ? ` (${failed.join(", ")})` : ""}`);
      settled.add(rule);
    }
    if (observation.ruling === "noIssue" && !(Array.isArray(observation.evidence) && observation.evidence.some((ref) => typeof ref === "string" && showsOwn(ref)))) {
      problems.push(`observations[${position}]: setting aside what an engine failed is a small pass; "noIssue" next to engineRules needs a look or measure observation${whose} in evidence that shows why the report does not hold here (a false report, or not applicable because of what you saw), otherwise the ruling is "finding", "otherCriterion" or "open"`);
    }
  });
  for (const rule of failed) {
    if (!settled.has(rule)) problems.push(`engine rule "${rule}" failed in the dossier part engine and no observation settles it. Name it in "engineRules" of the observation that handles it, one per rule and kind of element: ruling "finding" (with the finding), "otherCriterion" (with an entry in crossCandidates), "open" (with the point in missingNl), or "noIssue" with a look or measure observation${whose} that shows why the report does not hold here`);
  }
  return problems;
}

const shapeContext = (context: InstrumentContext): ShapeContext => ({ criterion: context.criterion, pageLabels: context.pageLabels, refProblem: (ref) => refProblem(ref, context) });

/** The verdict of the judge who works with instruments: the shape every verdict has, tied to the observation log. */
export function validateJudgeVerdict(input: unknown, context: JudgeContext): string[] {
  const problems = validateShape(input, shapeContext(context));
  if (input === null || typeof input !== "object") return problems;
  const verdict = input as Partial<Verdict>;
  if (verdict.verification !== undefined) problems.push("verification belongs in the verdict of the verifier, not of the judge");
  return [...problems, ...instrumentRules(verdict, context, context.session ?? null, "judge"), ...attemptRules(verdict, context, context.session ?? null)];
}

/**
 * A probe that did not work, or a part of the site that did not load, stays open in any round only
 * after a real attempt in the session of the agent that says so (#318): tried more than once and in
 * more than one way, as the finishing round must. What only shows after sending stays open only
 * when a press in that session had a request held back (#371). Without a session (a verdict
 * checked on its own) there is no log to hold it to.
 */
function attemptRules(verdict: Partial<Verdict>, context: InstrumentContext, session: string | null): string[] {
  if (session === null) return [];
  const missing = (Array.isArray(verdict.missingNl) ? verdict.missingNl : []).filter((point): point is string => typeof point === "string");
  return attemptProblems(missing, Array.isArray(verdict.attempts) ? verdict.attempts : [], "attempts", context, session);
}

/** What a point of a kind with an attempt asks for when it has none, in the words of `check-verdict`. */
function attemptNeededNl(prefix: string, field: string, place: number): string {
  if (prefix === NOT_SENT) return `"${NOT_SENT}:" stands only when a request that could change something was held back. Press what sends (the button, Enter in a chat) in your own session, with the fixed test values, and give one entry in ${field} with "missing": ${place}, saying what you pressed and which request the answer lists under "blocked", citing that observation. When nothing was held back, nothing was sent: what the page then shows is an ordinary observation, and the point gets an ordinary outcome`;
  return `${prefix === UNREACHABLE ? "a part of the site that did not load" : "an instrument that did not work"} stays open only after a real attempt: give one entry in ${field} with "missing": ${place}, saying what you tried, in which ways, and citing at least ${MIN_ATTEMPT_OBSERVATIONS} observations of your own session`;
}

/**
 * The rule for an attempt, the same in every round: each point "proef werkte niet:", "niet
 * bereikbaar:" or "versturen niet toegestaan:" has exactly one entry in `field`, and each entry says
 * what was tried. For the first two it cites at least two observations of the session; for the
 * last, an observation of the session in which the guard held back a request that could change
 * something, other than an `open` (a page sends by itself while it loads). `skipPoint` leaves out
 * points another rule already refuses.
 */
function attemptProblems(missing: string[], attempts: NonNullable<Verdict["attempts"]>, field: "attempts" | "finish.attempts", context: InstrumentContext, session: string, skipPoint: (prefix: string) => boolean = () => false): string[] {
  const problems: string[] = [];
  missing.forEach((point, position) => {
    const kind = openPoint(point).kind;
    if (kind && !skipPoint(kind.prefix) && KINDS_WITH_ATTEMPT.includes(kind.prefix) && attempts.filter((entry) => entry?.missing === position + 1).length !== 1) {
      problems.push(`missingNl[${position}]: ${attemptNeededNl(kind.prefix, field, position + 1)}`);
    }
  });
  const index = context.observations;
  const own = (ref: unknown): ref is string => typeof ref === "string" && sessionOfObservation(ref) === session && index.has(ref);
  const heldBack = (ref: unknown): boolean => own(ref) && index.get(ref)!.command !== "open" && (index.get(ref)!.writesHeldBack ?? 0) > 0;
  attempts.forEach((attempt, position) => {
    const at = `${field}[${position}]`;
    const point = typeof attempt?.missing === "number" ? missing[attempt.missing - 1] : undefined;
    const prefix = point === undefined ? undefined : openPoint(point).kind?.prefix;
    if (prefix === undefined || !KINDS_WITH_ATTEMPT.includes(prefix)) problems.push(`${at}: "missing" is the place in missingNl (counted from 1) of a point "proef werkte niet:", "${UNREACHABLE}:" or "${NOT_SENT}:"`);
    if (!isText(attempt?.triedNl, 40)) problems.push(`${at}: triedNl says what was tried, in which ways, and what the instrument answered`);
    const evidence = Array.isArray(attempt?.evidence) ? attempt.evidence : [];
    if (prefix === NOT_SENT) {
      if (!evidence.some(heldBack)) problems.push(`${at}: cite the observation of session "${session}" in which a request that could change something was held back: its answer lists it under "blocked" as "method: POST ..." or "socket: SEND ...". An observation of open does not count, because a page sends by itself while it loads. When nothing was held back, nothing was sent: the point is not "${NOT_SENT}:"`);
    } else if (new Set(evidence.filter(own)).size < MIN_ATTEMPT_OBSERVATIONS) problems.push(`${at}: a real attempt shows in the observation log: cite at least ${MIN_ATTEMPT_OBSERVATIONS} observations of session "${session}" (a command that failed counts), made in more than one way`);
    // A point "niet bereikbaar" lays the blame on the site: it stands only on a try the session saw fail (#916). One is
    // enough: a window that stays empty on a page that loads shows only when its own address is opened apart.
    else if (prefix === UNREACHABLE && !evidence.some((ref) => own(ref) && index.get(ref)!.unanswered))
      problems.push(`${at}: "${UNREACHABLE}:" stands only when the session saw the site not answer: cite among the attempts an observation of session "${session}" in which loading failed: an open (or replay, goto, back) that gave no page (a time-out, a connection that failed, a redirect loop), a status of 400 or more, or a request the run held back because the site was down or refused it ("blocked" lists it as "blockade"). An open that loep refused by its own rules (outside the scope, a logout), a file that downloads, a wrong command or a state that did not play is no try the site failed. A page that loaded shows no part that did not load: for a window that stays empty, open its own address apart. When it loads, measure it; when loep held back a request of the page itself, the point is "proef werkte niet:" or "${OUTSIDE_SCOPE}:"`);
    for (const ref of evidence) {
      const problem = typeof ref === "string" ? refProblem(ref, context) : "evidence reference is not text";
      if (problem) problems.push(`${at}: ${problem}`);
    }
  });
  return problems;
}

/** What `uncheckedFindingProblems` holds the findings of a round against. */
interface UncheckedContext extends InstrumentContext {
  session: string;
  /** The outcome that stood before this round; null when there was none. */
  before: Outcome | null;
}

/**
 * What is wrong with the account of the findings no other agent checks (`UncheckedFinding`): each is
 * seen twice, rests on a passage of the procedure, and, when it turns a pass, answers what that
 * pass says about the place. It asks for reasons and never refuses the finding itself.
 */
function uncheckedFindingProblems(field: string, keys: string[], entries: unknown, context: UncheckedContext): string[] {
  const problems: string[] = [];
  const index = context.observations;
  const refs = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const ownShowing = (ref: unknown): ref is string => typeof ref === "string" && sessionOfObservation(ref) === context.session && index.has(ref) && SHOWING.has(index.get(ref)!.command) && !index.get(ref)!.failed;
  const opens = [...index.entries()].filter(([id, ref]) => sessionOfObservation(id) === context.session && ref.command === "open" && !ref.failed).map(([id]) => observationNumber(id));
  const shown = refs(entries) as (Partial<UncheckedFinding> | null)[];
  for (const key of keys) {
    const at = `${field} "${key}"`;
    const matching = shown.filter((entry) => entry?.key === key);
    if (matching.length !== 1) {
      problems.push(`${at}: every finding needs exactly one entry, because nobody checks it after you, with the observations that showed it first and the ones that showed it again`);
      continue;
    }
    const entry = matching[0]!;
    const first = refs(entry.first).filter(ownShowing);
    const repeated = refs(entry.repeated).filter(ownShowing);
    if (first.length === 0) problems.push(`${at}: first needs a look or measure observation of session "${context.session}"`);
    if (repeated.length === 0) problems.push(`${at}: repeated needs a look or measure observation of session "${context.session}"`);
    // Seen again means: after a fresh `open`. What is read from a stored file has no page to open, and is read a second time.
    const again = repeated.some((later) =>
      first.some((earlier) => {
        const [from, to] = [observationNumber(earlier), observationNumber(later)];
        if (!(from < to)) return false;
        const stateless = STATELESS_COMMANDS.has(index.get(earlier)!.command) && STATELESS_COMMANDS.has(index.get(later)!.command);
        return stateless || opens.some((open) => from < open && open < to);
      }),
    );
    if (first.length > 0 && repeated.length > 0 && !again) problems.push(`${at}: the finding has to be seen again from a fresh page: an observation in repeated that was made after a new "open" that came after an observation in first. Nobody checks this finding after you, so one sighting is not enough`);
    if (typeof context.procedureText === "string" && !(isText(entry.ruleNl) && quotesProcedure(entry.ruleNl, context.procedureText))) {
      problems.push(`${at}: ruleNl quotes, between quotation marks and word for word (at least ${MIN_PROCEDURE_QUOTE} characters), the passage of the procedure for this criterion that calls this a fault, and says why it fits here. Is there no such passage, or does the procedure allow the case, then it is no finding: put what you saw in observations`);
    }
    if ((context.before === "passed" || context.before === "inapplicable") && !isText(entry.answersNl, 40)) {
      problems.push(`${at}: the verdict before yours was "${context.before}". answersNl says what that verdict says about this place, or that it did not look there, and which observation of yours shows otherwise`);
    }
    for (const ref of [...refs(entry.first), ...refs(entry.repeated)]) {
      const problem = typeof ref === "string" ? refProblem(ref, context) : "evidence reference is not text";
      if (problem) problems.push(`${at}: ${problem}`);
    }
  }
  for (const entry of shown) if (!keys.includes(entry?.key as string)) problems.push(`${field} "${String(entry?.key)}": there is no finding with this key`);
  return problems;
}

/** Outcomes the verifier may reach from what the judge said. It never turns a failure into a pass; an open question it may settle either way. */
export const VERIFIED_OUTCOMES: Record<Outcome, Outcome[]> = {
  passed: ["passed", "failed", "cantTell"],
  inapplicable: ["inapplicable", "failed", "cantTell"],
  failed: ["failed", "cantTell"],
  cantTell: ["cantTell", "failed", "passed"],
};

/** Selectors as a place names them (`div.venster`, `#menuknop`, `.tabs`), without file names. */
const SELECTOR_IN_PLACE = /(?<![\w./#-])(?:[a-z][\w-]*)?[.#][a-z_][\w-]*(?![\w-])/gi;
const FILE_NAME = /\.(?:html?|php|aspx?|png|jpe?g|gif|svg|webp|pdf|docx?|xlsx?|js|css|nl|com|org)$/i;

/**
 * What the judge's finding names and the verifier's version of it does not: elements in its places, and places on a
 * page. A finding that bundles several defects was confirmed as a whole while one of them had silently gone.
 */
export function leftOutParts(before: Finding, after: Finding): string[] {
  const places = (finding: Finding) => (Array.isArray(finding.locations) ? finding.locations : []).filter((place) => place && typeof place === "object");
  const text = [after.titleNl, after.observedNl, ...places(after).flatMap((place) => [place.where, place.text])].filter((part) => typeof part === "string").join("\n");
  const named = new Set(places(before).flatMap((place) => (typeof place.where === "string" ? (place.where.match(SELECTOR_IN_PLACE) ?? []) : [])).filter((selector) => !FILE_NAME.test(selector)));
  const stillNamed = (selector: string): boolean => new RegExp(`(?<![\\w-])${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "i").test(text);
  const count = (finding: Finding, page: string): number => places(finding).filter((place) => place.page === page).length;
  const pages = [...new Set(places(before).map((place) => place.page))];
  return [
    ...[...named].filter((selector) => !stillNamed(selector)).map((selector) => `"${selector}"`),
    ...pages.filter((page) => count(after, page) < count(before, page)).map((page) => (count(after, page) === 0 ? `any place on ${page}` : `${count(before, page) - count(after, page)} of the ${count(before, page)} places on ${page}`)),
  ];
}

/**
 * The final verdict, written by the verifier: every finding of the judge reproduced with
 * the verifier's own observations or dropped with a reason, and every pass attacked.
 */
export function validateVerification(input: unknown, context: VerificationContext): string[] {
  const problems = validateShape(input, shapeContext(context));
  if (input === null || typeof input !== "object") return problems;
  const verdict = input as Partial<Verdict>;
  problems.push(...instrumentRules(verdict, context, context.session), ...attemptRules(verdict, context, context.session));

  const index = context.observations;
  const ownShowing = (ref: unknown): boolean => {
    if (typeof ref !== "string" || sessionOfObservation(ref) !== context.session) return false;
    const observation = index.get(ref);
    return !!observation && SHOWING.has(observation.command) && !observation.failed;
  };
  const verification = verdict.verification;
  if (!verification || typeof verification !== "object") return [...problems, "verification: the final verdict must say what happened to every finding of the judge and how the verdict was attacked"];

  const judge = context.judge;
  if (verification.judgeOutcome !== judge.outcome) problems.push(`verification.judgeOutcome must be "${judge.outcome}", the outcome of the judge`);
  const allowed = VERIFIED_OUTCOMES[judge.outcome];
  if (OUTCOMES.includes(verdict.outcome as Outcome) && !allowed.includes(verdict.outcome as Outcome)) problems.push(`the judge said "${judge.outcome}"; the final outcome can only be ${allowed.join(", ")}`);

  const checks = Array.isArray(verification.findings) ? verification.findings : [];
  const finalKeys = new Set((Array.isArray(verdict.findings) ? verdict.findings : []).map((finding) => finding.key));
  const judgeKeys = judge.findings.map((finding, position) => finding.key ?? `F${position + 1}`);
  for (const key of judgeKeys) {
    const at = `verification.findings "${key}"`;
    const matching = checks.filter((check) => check.key === key);
    if (matching.length !== 1) {
      problems.push(`${at}: every finding of the judge needs exactly one entry`);
      continue;
    }
    const check = matching[0]!;
    if (check.reproduced === true) {
      if (!(Array.isArray(check.evidence) && check.evidence.some(ownShowing))) problems.push(`${at}: reproduced needs at least one look or measure observation of session "${context.session}"`);
      if (!finalKeys.has(key)) problems.push(`${at}: a reproduced finding stays in findings with the same key`);
      const before = judge.findings.find((finding, position) => (finding.key ?? `F${position + 1}`) === key);
      const after = verdict.findings?.find((finding) => finding.key === key);
      const gone = before && after ? leftOutParts(before, after) : [];
      if (gone.length > 0 && !isText(check.leftOutNl, 20)) problems.push(`${at}: your finding no longer names ${gone.join(", ")}, which the judge's finding does. Look at each: put back what you saw too, with every defect the judge named there, or say in leftOutNl why it is left out`);
    } else if (check.reproduced === false) {
      if (!DROP_REASONS.includes(check.dropped as (typeof DROP_REASONS)[number])) problems.push(`${at}: dropped must be one of ${DROP_REASONS.join(", ")}`);
      if (!isText(check.reasonNl, 20)) problems.push(`${at}: reasonNl must say why the finding was dropped`);
      // A drop rests on what the verifier saw itself, never on reading the judge's verdict alone. Only a session
      // that ran out of budget may leave a finding it did not get to without one, and then says so in "budget op:".
      const judgeFinding = judge.findings.find((finding, position) => (finding.key ?? `F${position + 1}`) === key);
      const findingPages = [...new Set((judgeFinding?.locations ?? []).map((location) => location?.page).filter((page): page is string => typeof page === "string"))];
      const ranOut = (Array.isArray(verdict.missingNl) ? verdict.missingNl : []).some((point) => typeof point === "string" && openPoint(point).kind?.prefix === "budget op" && namesFinding(point, key, findingPages));
      const own = Array.isArray(check.evidence) ? check.evidence.filter(ownShowing) : [];
      if (own.length === 0 && !(check.dropped === "notReproduced" && ranOut)) {
        problems.push(`${at}: a dropped finding needs in evidence at least one look or measure observation of session "${context.session}": where you looked for the defect and did not see it, or where you saw it and the procedure allows it or places it elsewhere. A claim about the site in reasonNl rests on such an observation too. Without one the finding stays, or, when your budget ran out after two extensions, it is "notReproduced" next to a point "budget op:" that names it (${[key, ...findingPages].join(" or ")})`);
      } else if (own.length > 0 && context.pagesOf && findingPages.some((page) => context.addressedPages?.includes(page)) && !own.some((ref) => context.pagesOf!(ref as string).some((page) => findingPages.includes(page)))) {
        problems.push(`${at}: a dropped finding is looked at where the judge saw it: cite an observation of your own made on ${findingPages.join(" or ")}, a page of its places`);
      }
      // That the norm does not call it a defect, or that it belongs elsewhere, is a reading. It rests on a passage of
      // the procedure, which is the reading of the norm this evaluation holds to, not on the verifier's own.
      if (check.dropped === "notSupported" && typeof context.procedureText === "string" && isText(check.reasonNl) && !quotesProcedure(check.reasonNl, context.procedureText)) {
        problems.push(`${at}: a finding dropped as notSupported rests on the procedure, not on your own reading: quote in reasonNl, between quotation marks and word for word (at least ${MIN_PROCEDURE_QUOTE} characters), the passage of the procedure for this criterion that allows the deviation, from "Wat het criterium vraagt", a decision rule, the way of working or the pitfalls. Is there no such passage, keep the finding`);
      }
      if (check.dropped === "wrongCriterion" && typeof check.belongsTo === "string" && typeof context.procedureText === "string" && isText(check.reasonNl) && !quotesProcedure(check.reasonNl, context.procedureText, check.belongsTo)) {
        problems.push(`${at}: a finding dropped as wrongCriterion rests on the procedure, not on your own reading: quote in reasonNl, between quotation marks and word for word (at least ${MIN_PROCEDURE_QUOTE} characters), the passage of the procedure for this criterion that places this defect under ${check.belongsTo} and names it. Is there no such passage, keep the finding`);
      }
      const unreceived = check.dropped === "wrongCriterion" && typeof check.belongsTo === "string" ? (context.cannotReceive?.(check.belongsTo) ?? null) : null;
      if (unreceived) problems.push(`${at}: ${unreceived}; passed on there it is a finding nowhere. Keep the finding under this criterion, and pass it on in crossCandidates as well if you want ${check.belongsTo} to see it`);
      if (check.dropped === "wrongCriterion" && !(typeof check.belongsTo === "string" && CRITERION_ID.test(check.belongsTo) && check.belongsTo !== context.criterion)) problems.push(`${at}: belongsTo must name the criterion the finding does belong to`);
      else if (check.dropped === "wrongCriterion" && !(Array.isArray(verdict.crossCandidates) && verdict.crossCandidates.some((cross) => cross?.criterion === check.belongsTo))) problems.push(`${at}: a finding that belongs to criterion ${check.belongsTo} reaches that criterion only through an entry for it in crossCandidates, with an observation of your own`);
      if (finalKeys.has(key)) problems.push(`${at}: a dropped finding cannot stay in findings`);
    } else problems.push(`${at}: reproduced must be true or false`);
  }
  for (const check of checks) if (!judgeKeys.includes(check.key)) problems.push(`verification.findings "${check.key}": the judge has no finding with this key; a finding of your own gets a key "V1" in findings and no entry here`);
  for (const key of finalKeys) if (typeof key === "string" && /^F\d+$/.test(key) && !judgeKeys.includes(key)) problems.push(`findings: "${key}" is not a finding of the judge; a finding of your own gets a key "V1"`);

  // A finding of the verifier's own: the judge never saw it, and nobody reads it after this.
  const added = [...finalKeys].filter((key): key is string => typeof key === "string" && /^V\d+$/.test(key));
  problems.push(...uncheckedFindingProblems("verification.added", added, verification.added, { ...context, before: judge.outcome }));

  if (judge.outcome === "failed" && verdict.outcome === "cantTell" && checks.some((check) => check.reproduced === true)) problems.push('a reproduced finding makes the outcome "failed"');
  // Dropping a finding as notSupported is a reading of the norm. A new "keuze nodig:" next to it
  // hands that reading on to whoever signs the report; the judge's own choices may stay.
  const choices = (points: unknown): number => (Array.isArray(points) ? points.filter((point) => typeof point === "string" && openPoint(point).kind?.prefix === "keuze nodig").length : 0);
  if (judge.outcome === "failed" && verdict.outcome === "cantTell" && checks.some((check) => check.dropped === "notSupported") && choices(verdict.missingNl) > choices(judge.missingNl)) {
    problems.push('a finding dropped as notSupported is your own reading of the norm; a new "keuze nodig:" point next to it hands that reading to whoever signs. Keep the finding, or drop it and name in reasonNl the text of the norm or the procedure that allows it. "keuze nodig:" is only for a choice the norm or the procedure leaves to the owner of the site');
  }
  // A finding the verifier could not see again, or that belongs elsewhere, does not come back as a recommendation at the same place.
  const goneFindings = judge.findings.filter((finding, position) => checks.some((check) => check.key === (finding.key ?? `F${position + 1}`) && (check.dropped === "notReproduced" || check.dropped === "wrongCriterion")));
  const gonePlaces = new Map(goneFindings.flatMap((finding) => placesOf(finding).map((place): [string, string] => [place, finding.key ?? "?"])));
  (Array.isArray(verdict.recommendations) ? verdict.recommendations : []).forEach((entry, position) => {
    const place = placesOf(entry).find((candidate) => gonePlaces.has(candidate));
    if (place) problems.push(`recommendations[${position}]: finding ${gonePlaces.get(place)} of the judge at this place (${place}) was dropped; it does not come back as a recommendation. If it is wrong, keep it as a finding; if it was not seen again, leave it out`);
  });
  if (judge.outcome !== "failed") {
    if (!isText(verification.attackNl, 30)) problems.push(judge.outcome === "cantTell" ? "verification.attackNl: say what you tried to settle what the judge left open" : `verification.attackNl: say what you tried to find a counterexample against "${judge.outcome}"`);
    if (!(Array.isArray(verification.attackEvidence) && verification.attackEvidence.some(ownShowing))) problems.push(`verification.attackEvidence: attacking "${judge.outcome}" needs at least one look or measure observation of session "${context.session}"`);
  }
  else if (isText(verification.attackNl) || (Array.isArray(verification.attackEvidence) && verification.attackEvidence.length > 0)) {
    problems.push(`verification.attackNl and attackEvidence belong to a verdict the judge passed, called inapplicable or left open; after "${judge.outcome}" leave them out and put what you saw in observations`);
  }
  for (const ref of Array.isArray(verification.attackEvidence) ? verification.attackEvidence : []) {
    const problem = typeof ref === "string" ? refProblem(ref, context) : "evidence reference is not text";
    if (problem) problems.push(`verification.attackEvidence: ${problem}`);
  }
  return problems;
}

export interface FinishContext extends InstrumentContext {
  /** The session the finisher worked in: only its own observations settle a point or show a finding. */
  session: string;
  /** The points that stood open, as the task lists them, in that order. */
  openPoints: string[];
  /** The outcome of the verdict this round started from; null when there was none that counts. */
  before: Outcome | null;
  /** The documents under the exemption for old office files; absent when there are none. */
  exempt?: ExemptDocuments;
}

/**
 * How much more room the finishing round gets than a judge, in commands and in minutes. It has
 * to measure what the sweep left out, in enough places to cover the criterion, so it must not
 * end on its budget the way the round before it did. The one place this number stands: the
 * tasks take their budget from it and the estimate its time per agent.
 */
export const FINISH_FACTOR = 3.5;

/** The kinds of open point a finishing round may still leave: what asks a person or a choice, what only shows after sending in a run that may not send, content of an address outside the scope, an instrument that did not work after a real attempt, and a part of the site that did not load on repeated tries. */
export const KINDS_AFTER_FINISH = ["mens nodig", "keuze nodig", NOT_SENT, OUTSIDE_SCOPE, "proef werkte niet", UNREACHABLE] as const;
/** A real attempt is more than one try: at least this many observations of the finisher's own session. */
export const MIN_ATTEMPT_OBSERVATIONS = 2;

const observationNumber = (id: string): number => Number(/-(\d+)$/.exec(id)?.[1] ?? Number.NaN);

/**
 * The verdict of the finishing round: a verdict of its own, tied to the observation log like
 * that of a judge, that settles what the evaluation itself left open. It may not hand the
 * question back: a point about coverage or budget is refused, an instrument that did not work
 * needs the attempt, and a finding is shown twice, the second time from a fresh page, because
 * no verifier comes after it.
 */
export function validateFinish(input: unknown, context: FinishContext): string[] {
  const problems = validateShape(input, shapeContext(context));
  if (input === null || typeof input !== "object") return problems;
  const verdict = input as Partial<Verdict>;
  if (verdict.verification !== undefined) problems.push("verification belongs in the verdict of the verifier; the finishing round writes finish");
  if (verdict.nothingFound !== undefined) problems.push("nothingFound says that not everything was measured; the finishing round measures it and leaves the field out");
  problems.push(...instrumentRules(verdict, context, context.session, "finisher"));

  const index = context.observations;
  const own = (ref: unknown): ref is string => typeof ref === "string" && sessionOfObservation(ref) === context.session && index.has(ref);
  const ownShowing = (ref: unknown): ref is string => own(ref) && SHOWING.has(index.get(ref)!.command) && !index.get(ref)!.failed;
  const refs = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const checkRefs = (value: unknown, at: string): void => {
    for (const ref of refs(value)) {
      const problem = typeof ref === "string" ? refProblem(ref, context) : "evidence reference is not text";
      if (problem) problems.push(`${at}: ${problem}`);
    }
  };

  // What may stay open, and what may not.
  const missing = (Array.isArray(verdict.missingNl) ? verdict.missingNl : []).filter((point): point is string => typeof point === "string");
  const finish = verdict.finish;
  const attempts = Array.isArray(finish?.attempts) ? finish.attempts : [];
  missing.forEach((point, position) => {
    const kind = openPoint(point).kind;
    if (!kind) return; // the rules every verdict has already say so
    if (!(KINDS_AFTER_FINISH as readonly string[]).includes(kind.prefix)) {
      problems.push(`missingNl[${position}]: "${kind.prefix}:" cannot stay after the finishing round. This round exists to measure what was missing, with a budget of its own: measure it, and decide. Only ${KINDS_AFTER_FINISH.map((prefix) => `"${prefix}:"`).join(", ")} may stay`);
    }
  });
  problems.push(...attemptProblems(missing, attempts, "finish.attempts", context, context.session, (prefix) => !(KINDS_AFTER_FINISH as readonly string[]).includes(prefix)));

  if (!finish || typeof finish !== "object") return [...problems, "finish: the verdict of the finishing round says what happened to every point that stood open, what it covers and where every finding was seen twice"];

  // Every point that stood open is accounted for.
  const points = Array.isArray(finish.points) ? finish.points : [];
  context.openPoints.forEach((text, position) => {
    const at = `finish.points, point ${position + 1}`;
    const entries = points.filter((entry) => entry?.point === position + 1);
    if (entries.length !== 1) return void problems.push(`${at}: every point of the task needs exactly one entry`);
    const entry = entries[0]!;
    if (!isText(entry.howNl, 20)) problems.push(`${at}: howNl says what was measured and where, or why the point stays open`);
    if (entry.settled === true) {
      if (!refs(entry.evidence).some(ownShowing)) problems.push(`${at}: a settled point needs at least one look or measure observation of session "${context.session}"`);
      // Two agents read this picture at its own size and differed: a third look at that size settles nothing.
      if (text.startsWith(DISPUTED_PICTURE) && !refs(entry.evidence).some((ref) => own(ref) && index.get(ref)!.piece)) problems.push(`${at}: two agents read this picture differently. Enlarge the piece it is about with "crop <ref> --at x,y,width,height" and cite that observation`);
    } else if (entry.settled === false) {
      // What turned out to lie outside the scope is not settled and holds nothing open. Which point that is, its entry says with the address: another point does not go along.
      const outside = missing.filter((point) => !holdsOpen(point)).flatMap(originsNamedIn);
      const isOutside = originsNamedIn(String(entry.howNl)).some((origin) => outside.includes(origin));
      if ((verdict.outcome === "passed" || verdict.outcome === "inapplicable") && !isOutside) problems.push(`${at}: a "${verdict.outcome}" outcome settles every point that stood open, except what lies outside the scope: such an entry names in howNl the address that its point "${OUTSIDE_SCOPE}:" in missingNl names`);
      else if (missing.length === 0) problems.push(`${at}: a point that is not settled stands in missingNl, with its kind`);
    } else problems.push(`${at}: settled must be true or false`);
    checkRefs(entry.evidence, at);
  });
  for (const entry of points) if (!(Number.isInteger(entry?.point) && entry.point >= 1 && entry.point <= context.openPoints.length)) problems.push(`finish.points: the task has no point ${String(entry?.point)}`);

  // Asked to judge what is left without the old documents, a finding on those alone answers another question (#964).
  if (asksForTheRest(context.openPoints)) {
    (Array.isArray(verdict.findings) ? verdict.findings : []).forEach((finding, position) => {
      if (onlyOnExempt(finding, context.exempt)) problems.push(`findings[${position}]: it lies only on a document under the exemption for old office files, and that finding is already kept. Leave it out and judge the criterion on everything else`);
    });
  }

  if (!isText(finish.coverageNl, 20)) problems.push('finish.coverageNl: say where was measured, with counts, such as "gemeten op 18 van de 18 paginatypen, breed en op 320 pixels, en in 5 geopende onderdelen"');

  // No verifier comes after this round.
  const keys = (Array.isArray(verdict.findings) ? verdict.findings : []).map((finding) => finding.key).filter((key): key is string => typeof key === "string");
  problems.push(...uncheckedFindingProblems("finish.findings", keys, finish.findings, context));
  return problems;
}

/**
 * The requirements of 1.4.13 that code measures apart, each with the words a finding that answers for it cannot do
 * without. One finding for both is fine, but one that names only one of them lost the other: the owner then repairs half.
 */
const CANDIDATE_ASPECTS = {
  escape: { says: (text: string) => /\besc(ape)?\b|wegklik|weg te klikken/i.test(text), asksNl: 'dat Escape de content niet sluit' },
  pointer: {
    // In one sentence: the pointer, and that the content goes away or cannot be reached.
    says: (text: string) => text.split(/(?<=[.;:])\s/).some((part) => /\bmuis|aanwijzer|cursor|\bwijst? /i.test(part) && /verdwijn|verdween|verdwenen|blijft (dan |daarbij )?niet|(gaat|valt|klapt|is) (dan |meteen |direct )?(weg|dicht)|niet (te bereiken|bereikbaar)/i.test(part)),
    asksNl: 'dat de content verdwijnt als de muis ernaartoe beweegt',
  },
} as const;
export type CandidateAspect = keyof typeof CANDIDATE_ASPECTS;

/** The identifier of a candidate another criterion passed on: "X247-01", "XV247-01", "XA247-01". */
const RECEIVED = /^X[VA]?\d+-\d+$/;
/** A reason that places something at another criterion: "hoort bij criterium 2.4.3", "valt onder 2.4.3". */
const BELONGS_TO = /\b(?:hoort|horen|valt|vallen)\s+(?:\w+\s+){0,2}(?:bij|onder)\s+(?:criterium\s+)?(\d\.\d\.\d{1,2})(?!\d)/gi;

/** The rows of a candidate that has more than one, or null: only those can have a ruling each. */
const rowsOf = (context: InstrumentContext, id: string): CandidateRow[] | null => {
  const rows = context.candidates?.find((candidate) => candidate.id === id)?.rows;
  return rows && rows.length > 1 ? rows : null;
};

/**
 * Every row of a candidate has one ruling. One ruling without `rows` is about all of them, which a defect never is by
 * itself: a list in which one row was a defect was called a finding, and nobody said anything about the others.
 */
function rowProblems(rulings: CandidateRuling[], context: InstrumentContext): string[] {
  const problems: string[] = [];
  for (const id of new Set(rulings.map((ruling) => ruling?.id))) {
    const rows = rowsOf(context, id);
    const own = rulings.filter((ruling) => ruling?.id === id);
    if (!rows) {
      if (context.candidateIds.includes(id) && own.some((ruling) => ruling.rows !== undefined && String(ruling.rows) !== "1")) problems.push(`candidates: "${id}" has no rows to choose from; leave "rows" out`);
      continue;
    }
    const numbers = rows.map((row) => row.nr);
    const count = new Map<number, number>();
    for (const ruling of own) {
      if (ruling.rows !== undefined && !(Array.isArray(ruling.rows) && ruling.rows.length > 0 && ruling.rows.every((nr) => numbers.includes(nr)))) problems.push(`candidates: "rows" of "${id}" is a list of its row numbers (1 to ${numbers.length}), such as [1, 3]`);
      if (ruling.rows === undefined && (ruling.ruling === "finding" || own.length > 1)) problems.push(`candidates: "${id}" has ${numbers.length} rows; ${own.length > 1 ? "with more than one ruling each says in \"rows\" which it is about" : 'a ruling "finding" says in "rows" which of them are the defect, and the others get a ruling of their own with the same id'}`);
      for (const nr of new Set(Array.isArray(ruling.rows) ? ruling.rows : numbers)) count.set(nr, (count.get(nr) ?? 0) + 1);
    }
    const unruled = numbers.filter((nr) => !count.has(nr));
    const twice = numbers.filter((nr) => count.get(nr)! > 1);
    if (unruled.length > 0) problems.push(`candidates: no ruling on row${unruled.length > 1 ? "s" : ""} ${unruled.join(", ")} of "${id}"; every row gets one`);
    if (twice.length > 0 && own.every((ruling) => ruling.rows !== undefined)) problems.push(`candidates: row${twice.length > 1 ? "s" : ""} ${twice.join(", ")} of "${id}" ${twice.length > 1 ? "have" : "has"} two rulings`);
  }
  return problems;
}

/**
 * What a ruling on a candidate of the sweep has to answer. The code measured the difference, so it is not reasoned
 * away: setting it aside takes an observation of one's own, and when pages differ from each other, one on each side.
 * In a measurement on the test site a judge and a verifier both saw the other order of the menu, and both passed it.
 */
function candidateProblems(verdict: Partial<Verdict>, context: InstrumentContext, showsOwn: (ref: string) => boolean, judge: boolean): string[] {
  const problems: string[] = [];
  const known = new Map((context.candidates ?? []).map((candidate) => [candidate.id, candidate]));
  (Array.isArray(verdict.candidates) ? verdict.candidates : []).forEach((ruling, position) => {
    const candidate = known.get(ruling?.id);
    if (!candidate) return;
    const at = `candidates[${position}]`;
    const refs = (Array.isArray(ruling.evidence) ? ruling.evidence : []).filter((ref) => typeof ref === "string" && showsOwn(ref));
    if (ruling.ruling === "noIssue") {
      // Who comes after the judge is asked for an observation on every candidate already.
      if (refs.length === 0 && judge && candidate.id.startsWith("S-") && (candidate.support === "gemeten" || candidate.rows !== undefined)) problems.push(`${at}: the sweep ${candidate.support === "gemeten" ? "measured" : "pointed at"} "${candidate.id}", so it is not set aside on reasoning alone; "noIssue" needs a look or measure observation of your session in evidence that shows why it is no defect`);
      else if (refs.length > 0 && context.pagesOf) {
        const about = (candidate.rows ?? []).filter((row) => !Array.isArray(ruling.rows) || ruling.rows.includes(row.nr));
        const pages = about.some((row) => row.pages.length === 0) ? [] : [...new Set(about.flatMap((row) => row.pages))];
        // An observation whose page is unknown, such as one in an embedded window, says nothing against the ruling.
        const looked = refs.flatMap((ref) => context.pagesOf!(ref));
        if (pages.length > 0 && looked.length > 0 && !looked.some((page) => pages.includes(page))) problems.push(`${at}: "noIssue" on ${ruling.rows ? `rows ${ruling.rows.join(", ")} of ` : ""}"${candidate.id}" needs an observation of your own where one of these rows is: ${pages.slice(0, 8).join(", ")}. The evidence is at ${[...new Set(looked)].join(", ")}`);
        const missing = (candidate.sides ?? []).filter((side) => !refs.some((ref) => context.pagesOf!(ref).some((page) => side.includes(page))));
        if (missing.length > 0) problems.push(`${at}: "${candidate.id}" is a difference between pages; "noIssue" needs an observation of your own on each side. Not looked at: ${missing.map((side) => `one of ${side.slice(0, 6).join(", ")}`).join("; and ")}`);
      }
    }
    if (ruling.ruling === "otherCriterion" && candidate.foundUnder !== undefined && ruling.criterion === candidate.foundUnder) problems.push(`${at}: "${candidate.id}" is a finding under ${candidate.foundUnder} already. The question here is whether ${context.criterion} is broken as well: rule "finding", or "noIssue" with your own observation and what ${context.criterion} asks that this does not break`);
    if (RECEIVED.test(candidate.id) && candidate.foundUnder === undefined && typeof context.procedureText === "string" && isText(ruling.reasonNl)) {
      // Another criterion saw this and placed it here. Sending it on, or back, on one's own reading is how a defect three
      // criteria saw ended at none of them: 2.4.3 gave it to 2.4.7, that one to 2.4.11, and that one to 2.4.3 again.
      if (ruling.ruling === "otherCriterion" && typeof ruling.criterion === "string" && !quotesProcedure(ruling.reasonNl, context.procedureText, ruling.criterion)) {
        problems.push(`${at}: "${candidate.id}" was placed here by another criterion. Passing it on to ${ruling.criterion} rests on the procedure, not on your own reading: quote in reasonNl, between quotation marks and word for word (at least ${MIN_PROCEDURE_QUOTE} characters), the passage of the procedure for this criterion that places this under ${ruling.criterion} and names it. Is there no such passage, decide it here: "finding", or "noIssue" with what you saw that makes it no defect`);
      }
      const elsewhere = ruling.ruling === "noIssue" ? [...ruling.reasonNl.matchAll(BELONGS_TO)].map((match) => match[1]!).find((id) => id !== context.criterion) : undefined;
      if (elsewhere && !quotesProcedure(ruling.reasonNl, context.procedureText, elsewhere)) problems.push(`${at}: "noIssue" says that nothing is wrong, and reasonNl says that it belongs to ${elsewhere}. Is something wrong, then rule "finding" here, or "otherCriterion" with the passage of the procedure that places it there; is nothing wrong, say what you saw that makes it no defect`);
    }
    if (ruling.ruling === "finding" && candidate.aspect !== undefined) {
      const aspect = CANDIDATE_ASPECTS[candidate.aspect];
      const finding = (Array.isArray(verdict.findings) ? verdict.findings : []).find((entry) => entry?.key === ruling.finding);
      if (finding && !aspect.says(`${finding.titleNl}. ${finding.observedNl}`)) problems.push(`${at}: finding "${ruling.finding}" does not say what "${candidate.id}" measured: ${aspect.asksNl}. Say it in titleNl or observedNl next to the rest, or give it a finding of its own; when it is not so, rule "noIssue" with your own observation`);
    }
  });
  return problems;
}

/** One row of a list in the dossier, in a candidate: where it is, in the words of the row, and the pages it is on; none when it is on more than the dossier names. */
export interface CandidateRow {
  nr: number;
  where: string;
  pages: string[];
}

/** One lead of the walk-through: something an auditor would notice. Not a finding. */
export interface Candidate {
  id: string;
  criterion: string;
  page: string;
  where: string;
  /** Every place, when code found the same on more than one; `where` names the first. */
  places?: string[];
  /** Only for rows of a list in the dossier: each, with its number. Every row gets a ruling (`CandidateRuling.rows`). */
  rows?: CandidateRow[];
  evidence: string[];
  noteNl: string;
  /** How strong the support is, so the judge knows what to measure again. */
  support: (typeof CANDIDATE_SUPPORT)[number];
  /** Only from code that compared pages: the pages on each side of the difference. Setting it aside asks for a look on each side. */
  sides?: string[][];
  /** Only from code that measured one requirement of several: which one. A finding that answers it says so. */
  aspect?: CandidateAspect;
  /** Only for a finding of a criterion that asks nearly the same (`NEIGHBOURS`): the criterion it is a finding of. */
  foundUnder?: string;
}

/**
 * gemeten: an instrument measured it; bekeken: looked at closely (crop, code, tree);
 * afgeleid: inferred, for example from something missing in a list or from a partial measurement;
 * alleen beeld: seen on a screenshot only.
 */
export const CANDIDATE_SUPPORT = ["gemeten", "bekeken", "afgeleid", "alleen beeld"] as const;

export interface CandidateList {
  pageType: string;
  page: string;
  /** The states the page was walked in, each with the observation of the look that opened it. */
  states: { nameNl: string; evidence: string[] }[];
  candidates: Candidate[];
  /** What could not be walked, with the reason. */
  notWalkedNl: string[];
}

export interface CandidateContext {
  pageType: string;
  pageLabels: string[];
  /** Ids of the criteria that have a procedure. */
  criteria: string[];
  /** Every candidate id starts with this, so ids are unique in a run (for example the page label). */
  idPrefix: string;
  observations: ObservationIndex;
}

const MAX_CANDIDATE_WORDS = 40;

export function validateCandidates(input: unknown, context: CandidateContext): string[] {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return ['the candidate list is not a JSON object: write { "pageType": ..., "page": ..., "states": [...], "candidates": [...], "notWalkedNl": [...] } as the task shows under "Vorm van het resultaat"'];
  const list = input as Partial<CandidateList>;
  const problems: string[] = [];
  const index = context.observations;
  const shows = (ref: unknown): boolean => typeof ref === "string" && index.has(ref) && SHOWING.has(index.get(ref)!.command) && !index.get(ref)!.failed;
  const showing = (refs: unknown): boolean => Array.isArray(refs) && refs.some(shows);
  const unknown = (refs: unknown): string[] => (Array.isArray(refs) ? refs.filter((ref) => typeof ref !== "string" || !index.has(ref)).map(String) : []);
  const quoted = (value: unknown): string => (value === undefined ? "nothing" : JSON.stringify(value));
  // The first observation in the same session after `ref` that shows something: where the look after an action usually is.
  const nextShowing = (ref: string): string | null => {
    const [session, from] = [sessionOfObservation(ref), observationNumber(ref)];
    let first: string | null = null;
    for (const id of index.keys()) if (sessionOfObservation(id) === session && observationNumber(id) > from && shows(id) && (first === null || observationNumber(id) < observationNumber(first))) first = id;
    return first;
  };
  // What each observation given is, so the walk sees in one go why none of them counts.
  const whyNotShowing = (refs: unknown): string => {
    const given = Array.isArray(refs) ? refs : [];
    if (given.length === 0) return 'evidence is empty: give the number of the look or measure observation that shows it, as its answer printed it under "id"';
    const reasons = given.flatMap((ref) => {
      if (typeof ref !== "string") return [`${quoted(ref)} is not an observation number`];
      const observation = index.get(ref);
      if (!observation) return [];
      const after = nextShowing(ref);
      const hint = after ? ` (the first look or measure after it is "${after}" (${index.get(after)!.command}); cite it only if it shows what you mean)` : "";
      return [observation.failed ? `"${ref}" (${observation.command}) failed, so it shows nothing${hint}` : `"${ref}" (${observation.command}) acts and shows nothing${hint}`];
    });
    return `${reasons.length > 0 ? `${reasons.join("; ")}. ` : ""}Commands that show: ${[...SHOWING].join(", ")}`;
  };
  const notInLog = (at: string, ref: string): string => `${at}: observation "${ref}" is not in the observation log; give a number exactly as the answer of one of your own commands printed it under "id"`;

  if (list.pageType !== context.pageType) problems.push(`pageType must be "${context.pageType}", not ${quoted(list.pageType)}`);
  if (!context.pageLabels.includes(list.page as string)) problems.push(`page ${quoted(list.page)} is not in the legend; this walk is on "${context.idPrefix}"`);
  const states = Array.isArray(list.states) ? list.states : [];
  if (states.length === 0) problems.push('states: name at least the state the page was first looked at in, as { "nameNl": "Breed, melding gesloten", "evidence": ["<the number of the look in that state>"] }');
  states.forEach((state, position) => {
    const at = `states[${position}]${isText(state?.nameNl) ? ` ("${state.nameNl}")` : ""}`;
    if (!isText(state?.nameNl, 3)) problems.push(`${at}: nameNl is missing: name the state in a few words, such as "Breed, melding gesloten"`);
    if (!showing(state?.evidence)) problems.push(`${at}: a walked state needs an observation of a look or measure command made in it; ${whyNotShowing(state?.evidence)}`);
    for (const ref of unknown(state?.evidence)) problems.push(notInLog(at, ref));
  });
  if (!Array.isArray(list.candidates)) problems.push("candidates must be a list; it may be empty ([])");
  if (!Array.isArray(list.notWalkedNl)) problems.push("notWalkedNl must be a list of sentences; it may be empty ([])");

  const candidates = (Array.isArray(list.candidates) ? list.candidates : []).map((candidate) => (candidate ?? {}) as Partial<Candidate>);
  const taken = new Set(candidates.map((candidate) => candidate.id).filter((id): id is string => typeof id === "string"));
  const nextFree = (): string => {
    for (let number = 1; ; number++) {
      const id = `${context.idPrefix}-K${String(number).padStart(2, "0")}`;
      if (!taken.has(id)) {
        taken.add(id);
        return id;
      }
    }
  };
  const ids = new Set<string>();
  candidates.forEach((candidate, position) => {
    const at = `candidates[${position}]${typeof candidate.id === "string" ? ` (${candidate.id})` : ""}`;
    if (typeof candidate.id !== "string" || !candidate.id.startsWith(`${context.idPrefix}-K`) || !/-K\d{2,}$/.test(candidate.id)) problems.push(`${at}: id must look like "${context.idPrefix}-K01" (the label of the page, -K and a number of at least two digits), not ${quoted(candidate.id)}; the first free one is "${nextFree()}"`);
    else if (ids.has(candidate.id)) problems.push(`${at}: id "${candidate.id}" is used twice; give this one "${nextFree()}"`);
    if (typeof candidate.id === "string") ids.add(candidate.id);
    if (!context.criteria.includes(candidate.criterion as string)) problems.push(`${at}: ${quoted(candidate.criterion)} is not a criterion with a procedure; take one from the list under "De criteria" in the task, written as "1.4.3"`);
    if (!context.pageLabels.includes(candidate.page as string)) problems.push(`${at}: page ${quoted(candidate.page)} is not in the legend; this walk is on "${context.idPrefix}"`);
    if (!isText(candidate.where, 3)) problems.push(`${at}: where is missing: the element in words and, if you can, a selector, with the state if it is not the first one`);
    if (!isText(candidate.noteNl, 10)) problems.push(`${at}: noteNl is missing: one sentence of what you saw, without a verdict`);
    else {
      const words = candidate.noteNl.trim().split(/\s+/).length;
      if (words > MAX_CANDIDATE_WORDS) problems.push(`${at}: noteNl is one sentence of at most ${MAX_CANDIDATE_WORDS} words; this one has ${words}`);
    }
    if (!CANDIDATE_SUPPORT.includes(candidate.support as Candidate["support"])) problems.push(`${at}: support must be one of ${CANDIDATE_SUPPORT.map((value) => `"${value}"`).join(", ")}, not ${quoted(candidate.support)}`);
    if (!showing(candidate.evidence)) problems.push(`${at}: a candidate needs at least one observation of a look or measure command that shows it; ${whyNotShowing(candidate.evidence)}`);
    for (const ref of unknown(candidate.evidence)) problems.push(notInLog(at, ref));
  });
  return problems;
}

/**
 * The version of the rules a verdict is held to: `validateJudgeVerdict`, `validateVerification` and
 * `validateFinish`, and what `ruleProblems` adds to them. It stands in the stamp of a verdict. Raise it when
 * a rule changes, so a refusal can say that the verdict was accepted under an earlier one. `evaluate` applies
 * the rules again whatever the stamp says, so a version that was not raised lets nothing through.
 */
export const VERDICT_RULES_VERSION = 11;

/** Every observation id a verdict leans on, sorted: what a stamp binds the verdict to. */
export function citedObservations(verdict: Verdict, observations: { has(ref: string): boolean }): string[] {
  const refs = [
    ...verdict.observations.flatMap((observation) => observation.evidence),
    ...verdict.findings.flatMap((finding) => finding.evidence),
    ...(verdict.resolved ?? []).flatMap((resolution) => [...resolution.observations, ...resolution.by]),
    ...(verdict.verification?.findings ?? []).flatMap((check) => check.evidence ?? []),
    ...(verdict.verification?.attackEvidence ?? []),
    ...(verdict.finish?.points ?? []).flatMap((point) => point.evidence ?? []),
    ...[...(verdict.verification?.added ?? []), ...(verdict.finish?.findings ?? [])].flatMap((entry) => [...(entry.first ?? []), ...(entry.repeated ?? [])]),
    ...(verdict.finish?.attempts ?? []).flatMap((attempt) => attempt.evidence ?? []),
    ...(verdict.attempts ?? []).flatMap((attempt) => attempt.evidence ?? []),
    ...(verdict.documentRulings ?? []).flatMap((entry) => entry.evidence ?? []),
  ];
  return [...new Set(refs.filter((ref) => observations.has(ref)))].sort();
}

/** What the dossier says of the pages of one document: the lists a criterion has to go through. */
type DocumentPages = { document?: unknown; pagesToLookAt?: { shown?: { page?: unknown }[] }; pagesToCompare?: { shown?: { page?: unknown }[] } };

/** The pages of the documents an agent has to see before a criterion passes, by label. Empty without a pdf, and for a criterion without such a list. */
export function documentPagesToSee(evidence: Record<string, unknown>): Map<string, number[]> {
  const rows = (evidence.documents as { documents?: DocumentPages[] } | undefined)?.documents;
  const lists = (Array.isArray(rows) ? rows : []).flatMap((row): [string, number[]][] => {
    const list = row.pagesToCompare ?? row.pagesToLookAt;
    const pages = (Array.isArray(list?.shown) ? list.shown : []).map((entry) => entry.page).filter((page): page is number => typeof page === "number");
    return typeof row.document === "string" && pages.length > 0 ? [[row.document, pages]] : [];
  });
  const most = shareOut(lists.map(([, pages]) => pages.length), PAGES_PER_RUN);
  return new Map(lists.map(([label, pages], index) => [label, pages.slice(0, most[index]!)]));
}

/**
 * A pass on a document rests on its pages, not on counts of its tags. A judge passed a report of tens of pages on the
 * number of its headings and a look at the first page, with the signs of trouble in the same dossier. So the check
 * counts which pages from the list were opened, in any round of this criterion. A document ruled "noIssue" is a small
 * pass of its own, so it asks the same when the criterion fails on something else. `leftOut`: the documents a
 * finishing round was told not to judge.
 */
export function documentPageProblems(verdict: Verdict, evidence: Record<string, unknown>, records: ReadonlyMap<string, PlacedRecordLike & { error?: string | null; options?: unknown }>, session: string, leftOut?: { has(label: string): boolean }): string[] {
  const passes = verdict.outcome === "passed" || verdict.outcome === "inapplicable";
  const cleared = new Set((verdict.documentRulings ?? []).filter((entry) => entry.ruling === "noIssue").map((entry) => entry.document));
  const toSee = new Map([...documentPagesToSee(evidence)].filter(([label]) => (passes || cleared.has(label)) && !leftOut?.has(label)));
  if (toSee.size === 0) return [];
  const own = new RegExp(`^[bva]-${verdict.criterion.replaceAll(".", "")}(?:-\\d+)?$`);
  const seen = new Set<string>();
  for (const [id, record] of records) {
    const from = sessionOfObservation(id);
    if (record.command !== "document" || record.error || (from !== session && !own.test(from))) continue;
    const label = Array.isArray(record.args) ? record.args[0] : undefined;
    for (const page of pagesOfOption((record.options as { page?: unknown } | null | undefined)?.page)) seen.add(`${String(label)} ${page}`);
  }
  return [...toSee].flatMap(([label, pages]) => {
    const missed = pages.filter((page) => !seen.has(`${label} ${page}`)).sort((a, b) => a - b);
    return missed.length === 0
      ? []
      : [`${passes ? `outcome "${verdict.outcome}"` : `documentRulings "noIssue" on ${label}`}: a document is judged on its pages, not on counts of its tags or on its first page. Of ${label} you did not open ${missed.length} of the ${pages.length} pages the dossier lists (${missed.slice(0, 20).join(", ")}${missed.length > 20 ? ", ..." : ""}). Open them with "document ${label} --page a-b", at most ${PAGES_AT_ONCE} at a time, and judge what you see; if that cannot be done, ${passes ? 'the outcome is "cantTell"' : `the ruling on ${label} is "open"`} with those pages in missingNl`];
  });
}

/** What a check on where the focus stood needs of one observation record. */
export interface FocusRecordLike {
  command: string;
  error: string | null;
  result: unknown;
  page?: { url?: string } | null;
}

const withoutHash = (url: string): string => url.replace(/#.*$/, "");

/**
 * At 2.1.4 the exception for focus covers a whole embedded window: a key that works with the focus
 * on another button in the same window still works only with the focus in the component. A finding
 * on an embedded window therefore stands only on a key pressed with the focus on the page around
 * it: a cited `key` observation whose focus is not in a frame, made on a page other than the window
 * opened on its own (procedure 2.1.4, N6).
 */
export function frameFocusProblems(verdict: Verdict, legend: Record<string, unknown>, records: ReadonlyMap<string, FocusRecordLike>): string[] {
  if (verdict.criterion !== "2.1.4" || verdict.outcome !== "failed") return [];
  const embedded = (label: string): string | null => {
    const entry = legend[label] as { embedded?: unknown; url?: unknown } | undefined;
    return entry && entry.embedded !== undefined && typeof entry.url === "string" ? entry.url : null;
  };
  const outside = citedObservations(verdict, records).filter((id) => {
    const record = records.get(id)!;
    const focus = (record.result as { focus?: { frame?: unknown } | null } | null)?.focus;
    return canonicalCommand(record.command) === "key" && record.error === null && focus != null && focus.frame === undefined;
  });
  return verdict.findings.flatMap((finding, position) => {
    const windows = [...new Set((finding.locations ?? []).map((location) => embedded(location?.page)).filter((url): url is string => url !== null))];
    if (windows.length === 0) return [];
    const shown = outside.some((id) => {
      const url = records.get(id)!.page?.url;
      return typeof url === "string" && windows.every((window) => withoutHash(window) !== withoutHash(url));
    });
    return shown ? [] : [`findings[${position}]: a single key that reacts in an embedded window (a page with "embedded" in the legend) is a shortcut under 2.1.4 only when it also works with the focus on an element of the page outside the window; focus on another button in the same window is focus in the component. Cite a "key" observation made on the page that embeds the window, whose focus is not in the window (no "[in venster: ...]"), and that shows the reaction (N6), or drop the finding`];
  });
}

/**
 * A finding on what stands on a page only because a request failed in this run is about the investigation, not
 * about the site. The sweep loaded the page twice to establish which texts those are (`partsNotLoaded` in the
 * legend), and the dossier says not to fail anything on them. On the test site a judge and a verifier kept to
 * that and the finishing round did not, so the check asks it, at every criterion.
 *
 * A location counts as such a place when it quotes such a text, or when every element its page was measured at
 * for the finding is the element of such a text or stands inside it.
 */
export function notLoadedProblems(verdict: Verdict, legend: Record<string, unknown>, records: ReadonlyMap<string, PlacedRecordLike>): string[] {
  const plain = (text: unknown): string => (typeof text === "string" ? text.replace(/\s+/g, " ").trim().toLowerCase() : "");
  const rowsOf = (label: unknown): { reasonNl: string; texts: { text: string; where: string }[] }[] =>
    (typeof label === "string" ? (legend[label] as { partsNotLoaded?: { rows?: { reasonNl: string; texts: { text: string; where: string }[] }[] } } | undefined)?.partsNotLoaded?.rows : undefined) ?? [];
  return verdict.findings.flatMap((finding, position) =>
    (finding.locations ?? []).flatMap((location) => {
      const rows = rowsOf(location?.page);
      if (rows.length === 0) return [];
      const quoted = plain(location.text);
      const paths = finding.evidence.flatMap((ref) => {
        const record = records.get(ref);
        const path = (record?.target as { path?: unknown } | null | undefined)?.path;
        return Array.isArray(path) && path.length > 0 && pagesOfObservation(record, legend).includes(location.page) ? [path.join(" >>> ")] : [];
      });
      const row = rows.find(({ texts }) => {
        // A text of a few characters, such as "[?]", is in many others: that one has to be the whole quotation.
        if (texts.some(({ text }) => quoted !== "" && (quoted === plain(text) || (plain(text).length >= 12 && quoted.includes(plain(text)))))) return true;
        return paths.length > 0 && paths.every((path) => texts.some(({ where }) => path === where || path.startsWith(`${where} > `)));
      });
      return row
        ? [`findings[${position}]: this place on ${location.page} shows a part of another party that did not load in this run, and what stands there is there only because of that: ${row.reasonNl} (partsNotLoaded in the legend). A visitor for whom the request works does not see it, so it is no finding at any criterion. Drop it. When the outcome depends on what the part shows once it loads, that is a point "proef werkte niet:" in missingNl`]
        : [];
    }),
  );
}
