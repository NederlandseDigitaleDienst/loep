import { comparedWithMeasurementNl, measuredWithNl, type JudgedOn } from "./judged-on.ts";
import type { History } from "./history.ts";
import type { Sample } from "../commands/sample.ts";
import type { Purpose } from "./purpose.ts";
import type { Basis } from "./basis.ts";
import { EXEMPTION_DATE_NL, type EvaluationDocuments } from "./documents.ts";
import { disputedReadingsOf, readingName, readingUrl } from "./shared-readings.ts";
import { failsOnlyOnExempt, onlyOnExempt, pointsWithoutExempt, type ExemptDocuments } from "./exemption.ts";
import { sha256, stableId } from "./canonical.ts";
import type { FindingCutout } from "./cutout.ts";
import { adjustedVerdict, findingFingerprint, PARTY_NL, type AdjustedBy, type Adjustments, type OutcomeAdjustment, type Withdrawal } from "./adjustment.ts";
import type { Defect, MergeRecord } from "./defects.ts";
import type { Weighing, WeighingRecord } from "./weighing.ts";
import type { SummaryRecord } from "./executive-summary.ts";
import type { Manifest, SweepToolchain } from "./manifest.ts";
import type { RoleExtensions } from "./budget.ts";
import type { KeyCheck } from "./keycheck.ts";
import { MODEL_UNKNOWN, type RoleModels } from "./models.ts";
import type { RecordedVia } from "./recorded.ts";
import { holdsOpen, openPoint, originsNamedIn, OUTSIDE_SCOPE, shadowPartOf, vendorElementsIn, WITHIN_REACH, type CrossLoop, type FindingMove, type Recommendation, type Finding, type Observation, type Outcome, type Verdict } from "./verdict.ts";
import { compareCriterionIds, CRITERIA, en301549Clause, GUIDELINES, PRINCIPLES, understandingUrl, type Criterion, type WcagVersion } from "./wcag.ts";

/** "untested" means no verdict was reached at all; it is never rounded up to anything else. */
export type CriterionOutcome = Outcome | "untested";

export const OUTCOME_LABEL: Record<CriterionOutcome, string> = {
  passed: "Voldoet",
  failed: "Voldoet niet",
  inapplicable: "Niet van toepassing",
  cantTell: "Kan niet bepalen",
  untested: "Niet beoordeeld",
};

/** Whose components a site is built with, as whoever starts the evaluation says it: every element whose name starts with one of the prefixes is theirs. */
export interface Vendor {
  tagPrefixes: string[];
  /** What the report calls them, such as "designsysteem". */
  nameNl: string;
}

/**
 * The vendor's elements a finding touches: for every observation it cites the innermost one
 * around the element (a page built from components sits inside the vendor's page element
 * everywhere, which says nothing), and those its locations name. Read from recorded names.
 * It says where the finding is, not whose fault it is: the cause can lie in the component or
 * in how the site uses it.
 */
export function vendorTagsOf(finding: { locations: { where: string }[]; targets?: { path: string[] }[] }, vendor: Vendor): string[] {
  const ofVendor = (text: string): string[] => vendorNames(text, vendor);
  const innermost = (finding.targets ?? []).map((target) => ofVendor(target.path.join(" > ")).at(-1)).filter((name): name is string => name !== undefined);
  return [...new Set([...innermost, ...finding.locations.flatMap((location) => ofVendor(location.where))])].sort();
}

const vendorNames = (text: string, vendor: Vendor): string[] => vendorElementsIn(text, vendor.tagPrefixes);

/** The element a piece of a selector chain ends at, by name; null when the last step gives only an id or a class. */
const hostOf = (piece: string): string | null => /^[a-z][a-z0-9-]*/i.exec(piece.split(" > ").at(-1)!.trim())?.[0]?.toLowerCase() ?? null;

/**
 * Why the repair of a finding lies inside a component of the vendor, in Dutch; null when the
 * recorded names do not show that. Touching a component is not enough: a site built from
 * components touches one with every click, and where a defect shows does not say who repairs
 * it. What counts is that the advice is about the inside:
 *
 * - the advice names an element of the vendor, and an observation the finding cites lies in the
 *   shadow tree of that element (each piece of a selector chain after the first is inside the
 *   shadow root of the element the piece before it ends at);
 * - the advice names a part of that shadow tree itself (see `shadowPartOf`).
 *
 * An advice that names a component as the thing to use ("toon de fout met x-validation-list")
 * gives neither. An advice that also says what the site can do within its own reach leaves the
 * owner to the judge: then there is something for the site to do.
 */
export function vendorInsideReason(finding: { fixNl: string; locations: { where: string }[]; targets?: { path: string[] }[] }, vendor: Vendor): string | null {
  if (WITHIN_REACH.test(finding.fixNl)) return null;
  const hosts = new Set((finding.targets ?? []).flatMap((target) => target.path.slice(0, -1).map(hostOf)));
  const entered = vendorNames(finding.fixNl, vendor).find((name) => hosts.has(name));
  if (entered) return `de oplossing noemt ${entered} en de waarneming ligt in de schaduwboom van dat element`;
  const named = shadowPartOf(finding.fixNl, vendor.tagPrefixes, vendorTagsOf(finding, vendor));
  return named ? `de oplossing noemt ${named.part}, een deel in de schaduwboom van ${named.of}` : null;
}

/**
 * Record what a finding has to do with the vendor: the elements it touches, and the owner when
 * the repair lies inside one of them. The owner the judge named is kept next to it, so a report
 * can show both where they differ.
 */
export function markVendor(finding: ReportFinding, vendor: Vendor): void {
  const tags = vendorTagsOf(finding, vendor);
  if (tags.length > 0) finding.vendorTags = tags;
  const reason = vendorInsideReason(finding, vendor);
  if (!reason || finding.owner === "leverancier") return;
  finding.judgedOwner = finding.owner;
  finding.ownerReasonNl = reason;
  finding.owner = "leverancier";
}

export interface ReportFinding extends Omit<Finding, "owner"> {
  /** The issues in which audit firms disagree on the reading this finding rests on, with the status they had in the list of this loep (#969). Absent when it names none. */
  disputedReadings?: { nameNl: string; statusNl: string; url: string }[];
  /** Who repairs it. What the judge named, unless the recorded names show that the repair lies inside a component of the vendor. */
  owner: string;
  /** The severity the judge gave, when the weighing step set `severity` from what it recorded. */
  judgedSeverity?: Finding["severity"];
  /** Which groups the finding hinders, what happens to them and for which core task; absent until the weighing step ran. */
  weighing?: Weighing;
  /** The owner the judge named, when `owner` was set to the vendor because the code says so. Absent when they are the same. */
  judgedOwner?: string;
  /** Why `owner` differs from `judgedOwner`, as a clause a report can print. */
  ownerReasonNl?: string;
  /** The vendor's elements the finding touches; absent when there are none or no vendor was given. */
  vendorTags?: string[];
  /** Stable across re-evaluations as long as criterion, component and place stay the same. */
  id: string;
  criterion: string;
  /**
   * The elements the finding is about, taken from the session observations it cites: the page
   * label, the element's durable selector chain and the state it was observed in. With these,
   * grouping findings by element needs no reading of prose.
   */
  targets?: { page: string; path: string[]; state: string | null }[];
  /**
   * Where the report cuts the picture of the finding from: a screenshot of the run, the rectangle
   * and where the element lies in it (see `findingCutout`). Absent when the run has no picture
   * with a bounding box of an element the finding cites.
   */
  cutout?: FindingCutout;
  /**
   * Whether the finding was seen a second time from a fresh page: by a verifier ("reproduced"),
   * or by the agent of the finishing round itself ("repeated"), after whom no verifier comes.
   * "added": the verifier found it and saw it twice, and nobody else did. "unverified": added by the
   * verifier in a verdict from before that was asked, seen once. Absent when no verification was done.
   */
  verification?: { status: "reproduced" | "added" | "unverified" | "repeated"; evidence: string[] };
  /**
   * A finding a verifier moved to another criterion on which no round there decided (#817): it stands
   * here so it does not vanish. Absent for every other finding, and in an evaluation from before this was kept.
   */
  moved?: FindingMove;
  /** Only with a finding under `withdrawnFindings`: who withdrew it, why, and what they checked (#339). */
  withdrawn?: Withdrawal;
}

/** The outcomes a person can record for an open point: there is nothing left to leave open. */
export const ANSWER_OUTCOMES = ["passed", "failed", "inapplicable"] as const;
export type AnswerOutcome = (typeof ANSWER_OUTCOMES)[number];

/**
 * What a person established about one open point. The name of the person stands only in the
 * file of the run the answer was recorded in; an evaluation, and so a report, carries the role.
 */
export interface PointAnswer {
  /** The open point as the verdict has it, with its kind. */
  pointNl: string;
  /** What the person did or decided. */
  didNl: string;
  outcome: AnswerOutcome;
  role: string;
  answeredAt: string;
  /** Set when no person but an instrument of loep gave the answer: the watch on the session closes the point about its duration. */
  instrument?: true;
  /** How a person's answer came about: confirmed at a terminal, or recorded by the agent in the conversation. `answeredAt` is the moment of the confirmation. Absent in an answer from before this was kept, and in one of an instrument. */
  recordedVia?: RecordedVia;
}

/** Who or what established the outcome of a criterion: the verifier, the finishing round, or a person. */
export const ESTABLISHED_BY_NL = {
  verification: "de controle",
  finishing: "de aanvullende meting",
  person: "een persoon",
  sessionWatch: "de meting van de sessieduur",
} as const;
export type EstablishedBy = keyof typeof ESTABLISHED_BY_NL;

export interface Established {
  by: EstablishedBy;
  /** One sentence for a reader: how the outcome was established. */
  noteNl: string;
  /** With "finishing": where the agent measured, in its own words. */
  coverageNl?: string;
  /** The verdict that stood before the one that counts now: kept, so a reader sees what was replaced. Absent when the verifier's verdict counts. */
  before?: { roundNl: string; outcome: Outcome | null; summaryNl: string; missingNl: string[] };
}

/** A recommendation as the report has it: with an identifier of its own, under the criterion whose procedure gave it. It never counts for the outcome. */
export interface ReportRecommendation extends Recommendation {
  id: string;
  criterion: string;
  component: string | null;
}

export interface CriterionResult {
  id: string;
  titleNl: string;
  level: string;
  versions: WcagVersion[];
  principle: string;
  guideline: string;
  en301549: string;
  understandingUrl: string;
  outcome: CriterionOutcome;
  rule: string | null;
  summaryNl: string;
  observations: Observation[];
  findings: ReportFinding[];
  /**
   * Findings that lie only on documents under the exemption for old office files (#964): seen and
   * kept, but no part of the outcome. Absent when there is none.
   */
  exemptFindings?: ReportFinding[];
  /** Findings a person withdrew before the report was signed (#339): kept and shown, but no part of the outcome. Absent when there is none. */
  withdrawnFindings?: ReportFinding[];
  /** What a person made of the outcome the agents gave (#339). Absent when nobody adjusted it. */
  adjustment?: OutcomeAdjustment;
  /** Recommendations under a rule of the procedure, with any outcome. Absent when there is none, and in an evaluation from before recommendations existed. */
  recommendations?: ReportRecommendation[];
  missingNl: string[];
  /** Points about this investigation in a criterion whose outcome does not hang on them, such as a probe that did not work in a failed criterion (#318), and with any outcome what lies outside the scope (#965). Absent when there are none, and in older evaluations. */
  limitsNl?: string[];
  /** What the outcome rests on, derived from what the verdict cites (#318): an instrument, what an agent saw, a person, or nothing yet. Absent in older evaluations. */
  basis?: Basis;
  /** The same per examined place, in the order of `observations`. Absent in older evaluations. */
  placeBasis?: ("measured" | "observed")[];
  /**
   * With "cantTell": no deviation was found, but not everything was measured; `coverageNl` says
   * what was. The outcome stays "cantTell" and counts as open. Absent when the question is
   * really open, and in an evaluation from before this was kept.
   */
  nothingFound?: { coverageNl: string };
  /**
   * What each round concluded, so a reader can see how firm the verdict is: `a` is the judge,
   * `final` the verifier, `finish` the finishing round (present only for a criterion that had
   * one). `b` and `agreement` belonged to an older chain with a second judge. They are still
   * written, as null and "onvolledig", so the shape of the file does not change; the report
   * does not read them.
   */
  rounds: { a: Outcome | null; b: Outcome | null; final: Outcome | null; finish?: Outcome | null };
  /** Who or what established the outcome. Absent for a criterion without a verdict, and in an evaluation from before this was kept. */
  established?: Established;
  /** What a person recorded about the open points of this criterion, also when not every point is answered yet. Absent when there is none. */
  answers?: PointAnswer[];
  agreement: "eens" | "oneens" | "onvolledig";
  challengeNl: string | null;
  droppedNl: string[];
  /** Findings of the judge that the verifier did not keep, each with the reason. Absent when no verification was done. */
  dropped?: DroppedFinding[];
  procedure: { version: number; sha256: string; class: string; limitsNl: string | null } | null;
  provenance: { dossierSha256: string | null; verdictSha256: Record<string, string | null> };
  /**
   * The verdict that counts did not come because the model was not there (a limit or a failure of
   * the service): the last round that was given up on, was skipped with the kind "storing". The
   * report says so, and `feedback` drafts no issue, since it is no fault of loep. Absent otherwise.
   */
  outage?: true;
  /**
   * Candidates this criterion and another passed on to each other: looked at by both, and each
   * said it belongs to the other. They leave neither criterion open; the report names them at both.
   * Absent when there is none.
   */
  crossLoops?: CrossLoop[];
}

export const DROP_REASON_NL: Record<string, string> = {
  notReproduced: "niet bevestigd",
  wrongCriterion: "hoort bij een ander criterium",
  notSupported: "volgens de norm of de procedure geen fout",
};

export interface DroppedFinding {
  key: string;
  titleNl: string;
  locations: { page: string; where: string }[];
  reason: string;
  reasonNl: string;
  belongsTo: string | null;
}

/** The findings of the judge that are not in the final verdict, with what the verifier wrote about each. */
export function droppedFindings(judge: Verdict | null, final: Verdict | null): DroppedFinding[] {
  if (!judge || !final?.verification) return [];
  const result: DroppedFinding[] = [];
  judge.findings.forEach((finding, position) => {
    const key = finding.key ?? `F${position + 1}`;
    const check = final.verification!.findings.find((entry) => entry.key === key);
    if (!check || check.reproduced) return;
    result.push({ key, titleNl: finding.titleNl, locations: finding.locations, reason: check.dropped ?? "notReproduced", reasonNl: check.reasonNl ?? "", belongsTo: check.belongsTo ?? null });
  });
  return result;
}

export const droppedLine = (dropped: DroppedFinding): string =>
  `${dropped.titleNl} (${dropped.locations.map((location) => location.page).join(", ")}): ${DROP_REASON_NL[dropped.reason] ?? dropped.reason}${dropped.belongsTo ? ` (${dropped.belongsTo})` : ""}. ${dropped.reasonNl}`;

export interface Signature {
  name: string;
  role: string;
  organisation: string;
  signedAt: string;
  statementNl: string;
  /** Hash of the evaluation without its signature: what exactly was signed. */
  evaluationSha256: string;
  /** Hash of the seal the signer signed: evidence-index.json, which names the evidence of the run with its hash. */
  sealSha256: string;
  /**
   * The report the signature is about: each file under report/ with its hash, as the signer read it.
   * The report itself stands outside the seal, so this is what makes a changed or missing report
   * visible to verify. Absent in a signature from before this was kept.
   */
  report?: Record<string, string>;
  /** How the signature came about: "terminal", the signer typed the start of the seal back. An agent never signs. Absent in a signature from before this was kept. */
  recordedVia?: RecordedVia;
}

/** An embedded frame as the report names it under the scope, so whoever signs sees what was left out and why. */
export interface ScopeFrame {
  address: string;
  descriptionNl: string;
  /** What kind of frame it is, and what that means for the evaluation, in the words of the site model. */
  kindNl: string;
  standingNl: string;
  counts: boolean;
  reasonNl: string | null;
  /** The role of the person who decided the kind; null when the explorer did. */
  decidedBy: string | null;
}

export interface BrowserUse {
  name: string;
  engine: string;
  version: string | null;
  used: boolean;
  /** "alle metingen", or which kinds of measurement the browser repeated as a second opinion and how many. Empty for a browser that was not used. */
  usedForNl: string;
}

export interface Evaluation {
  schema: "loep/evaluation/1";
  /** `descriptionNl`: what the site is and who it is for, as the explorer wrote it down. Absent when the site model has none. */
  site: {
    name: string;
    baseUrl: string;
    /** The address the report names for the site, when that is not `baseUrl`: the one given with `evaluate --url`, or the origin in a run with a login, whose start address is a page behind it. Read it with `siteAddressOf`. */
    address?: string;
    /** Every origin of the site, the one of `baseUrl` first. Only when the site is spread over more than one (`inventory --also-origin`); read it with `siteOrigins`. */
    origins?: string[];
    organisation: string | null;
    descriptionNl?: string;
  };
  /** Whose components the site is built with; absent when nobody said. */
  vendor?: Vendor;
  evaluatedAt: string;
  /** What the investigation is for (#318), from `purpose`. Absent in older evaluations: those were to improve. */
  purpose?: Purpose;
  method: { name: string; version: string; url: string; typeNl: string; deviationsNl: string[] };
  standards: { wcag: string[]; en301549: string };
  /** `frames`: what the site model says each embedded frame is, whether it counts and why. Absent without a site model, without frames, and in older evaluations. */
  scope: { includedNl: string[]; excludedNl: string[]; frames?: ScopeFrame[] };
  sample: Sample;
  baseline: { browsers: { name: string; version: string | null; engine: string }[]; assistiveTechnology: { name: string; version: string }[]; noteNl: string };
  /**
   * Every browser the toolbox can measure in: the version that ran in this run and what it was
   * used for. A browser that was not used has no version. A browser that ran in two versions
   * has a row for each. Absent in an evaluation from before this was kept.
   */
  browsers?: BrowserUse[];
  technologies: string[];
  toolchain: Omit<Manifest, "steps">;
  /**
   * Only in a copy made with `variant` whose sweep was measured with other code than `toolchain`: the code of the sweep
   * (from variant.json). `toolchain` is then the code of the agent phases. Absent in every other evaluation.
   */
  sweepToolchain?: SweepToolchain;
  /** Every implementation that answered a measurement of an agent, read from the observations. Absent in an evaluation without sessions or from before this was kept. */
  instruments?: { implementation: string; version: string | null; licence: string | null; usedForNl: string[]; measurements: number }[];
  /**
   * `model` is what the operator named with `evaluate --model`. `models` is what each agent itself gave when it started
   * its session, counted per role; the toolbox cannot check either. `models` is absent in a run without sessions and in older evaluations.
   */
  /**
   * Machine-readable: the verdicts were drafted by a language model (EU AI Act, article 50), with
   * the models as they were reported and where a person comes in. Absent in older evaluations.
   */
  aiGenerated?: AiGenerated;
  /** When this version of loep was last measured as a whole, against what, and what came out; null when it never was. Absent in older evaluations. */
  versionAccuracy?: VersionAccuracy | null;
  /**
   * The agents and models that `audit waves` made the walks and verdicts with; null when that is not known for
   * all of them. Unlike `judgment.models` this is what loep passed along. Absent in older evaluations (#794).
   */
  judgedOn?: JudgedOn[] | null;
  /** Only in a run marked a trial with `evaluate --trial <name>`: it tries out loep itself, and is no audit of a release. Comes on the sheet of the run (#925). */
  trial?: string;
  /** Only in a run on a test site with a key: how this judgement stands against the defects built into that site. Absent for every other run, and in older evaluations (#781). */
  keyCheck?: KeyCheck;
  judgment: {
    model: string;
    models?: RoleModels[];
    /** Per role: how many sessions there were and how many added to their own budget, and how often. Absent in a run without sessions and in older evaluations. */
    extensions?: RoleExtensions[];
    rounds: string[];
    promptTemplates: Record<string, string>;
  };
  criteria: CriterionResult[];
  summary: Record<WcagVersion, Record<CriterionOutcome, number> & { total: number }>;
  limitationsNl: string[];
  /**
   * How the judgment was reached: a walk-through, a judge with instruments and a verifier.
   * Absent only in an evaluation of an older chain; the report describes every evaluation as made this way.
   */
  chain?: EvaluationChain;
  /** Findings grouped into the things to repair. Absent in an evaluation from before this step existed. */
  defects?: Defect[];
  merge?: MergeRecord;
  /** Whether the step ran that weighs each finding by the groups it hinders, and the core tasks it named. Absent in an evaluation from before this step existed. */
  weighing?: WeighingRecord;
  /** The summary for whoever leads the organisation, written by a language model and held to the report by a check. Absent when none was written. */
  executiveSummary?: SummaryRecord;
  /** Per page label, the states in which the page was measured besides the way it loads. */
  measuredStates?: Record<string, string[]>;
  /** The pages of the sample that the sweep could not measure: there is no evidence of them but what a judge looked at. Absent when every page was measured, and in older evaluations. */
  unmeasuredPages?: { label: string; url: string; reasonNl: string }[];
  /** The documents of the site: found, examined and not examined. Absent when the site has none, and in older evaluations. */
  documents?: EvaluationDocuments;
  /**
   * The earlier evaluation this one follows up, kept only when that one was signed: a reader
   * can look up a signed report, not a concept. `diff` writes what changed between any two
   * evaluations, concepts too, as a working document of its own.
   */
  followsUp?: { evaluatedAt: string; sha256: string; signedAt: string };
  /** With `followsUp`: the rounds before this one, and what became of the defects of the last of them (#150). Absent otherwise, and in older evaluations. */
  history?: History;
  /** Stands next to evaluation.json, outside the seal (`signed/signature.json`); attached when the evaluation is read. */
  signature: Signature | null;
}

export interface EvaluationChain {
  kind: "instruments";
  /** What the evidence gate found before anything was judged; null when the run has no gate result. */
  gate: { sufficient: boolean; checks: number; checksPassed: number; exploreRounds: number; acceptedNl: string[]; limitationsNl: string[]; /** The pictures an agent looked at after the fixed checks: how many sheets, and how many page types had none. Absent when nobody looked, and in older evaluations. */ review?: { sheets: number; pageTypesWithoutSheet: number } } | null;
  /** Whether requests that can change something were let through, and on what ground. */
  writes: {
    allowed: boolean;
    noteNl: string;
    /** The site was on this machine and could send with --allow-writes: a new evaluation that declares a chat next to it keeps that flag. Absent otherwise, and in older evaluations. */
    local?: true;
  };
  /** POST requests that only read and were let through, such as a question to a search service or the request of an embedded player. Absent when there were none, and in older evaluations. */
  reads?: { method: string; origin: string; path: string; /** The search service whose form a body had to have; absent in evaluations from before it was asked. */ service?: string; reasonNl: string; /** A fixed read rule of loep, such as the POST of an embedded video player; absent for a rule of the site model. */ fixed?: true; /** A fixed rule for a test server on this machine. */ extra?: true; /** A fixed rule of loep for the test environment of the run, such as a Connect call that only reads. */ testEnvironment?: true }[];
}

/** The verdict of the judge (`a`), that of the verifier (`final`) and that of the finishing round, for a criterion that had one. */
export interface RoundVerdicts {
  a: Verdict | null;
  final: Verdict | null;
  finish?: Verdict | null;
  /** The verdict of the finishing round before the one that counts, when the round ran again with `tasks --again`: kept, and shown as what stood before. */
  finishBefore?: Verdict | null;
}

/** Whether an open point is about this investigation and not something the owner of the site can do: a limit of loep, an unreachable part, or content outside the scope. */
export function aboutThisInvestigation(point: string): boolean {
  const kind = openPoint(point).kind;
  return kind !== null && (kind.reader !== "owner" || kind.prefix === OUTSIDE_SCOPE);
}

/**
 * The open points of a criterion, split into what stays open and what is a limit (#318): in a failed
 * criterion every point about this investigation is a limit, because the outcome stands without it. What lies outside
 * the scope is a limit with any outcome (#965), unless a verdict from before that rule left the criterion open on it alone.
 */
export function splitPoints(points: string[], outcome: string): { openNl: string[]; limitsNl: string[] } {
  if (outcome !== "failed") return (outcome === "cantTell" || outcome === "untested") && !points.some(holdsOpen) ? { openNl: points, limitsNl: [] } : { openNl: points.filter(holdsOpen), limitsNl: points.filter((point) => !holdsOpen(point)) };
  return { openNl: points.filter((point) => !aboutThisInvestigation(point)), limitsNl: points.filter(aboutThisInvestigation) };
}

/** What lies outside the scope as the scope of the report names it: per origin, with the criteria a verdict named it at. */
export function outsideScopeNl(criteria: readonly Pick<CriterionResult, "id" | "missingNl" | "limitsNl">[]): string[] {
  const named = new Map<string, Set<string>>();
  for (const criterion of criteria) {
    for (const point of [...criterion.missingNl, ...(criterion.limitsNl ?? [])].filter((each) => !holdsOpen(each))) {
      for (const origin of originsNamedIn(point)) named.set(origin, (named.get(origin) ?? new Set<string>()).add(criterion.id));
    }
  }
  return [...named].sort(([a], [b]) => a.localeCompare(b)).map(([origin, ids]) => `Inhoud van ${origin}, een adres dat niet bij dit onderzoek hoort. Genoemd bij ${[...ids].sort(compareCriterionIds).join(", ")}; die criteria zijn beoordeeld op wat er wel bij hoort`);
}

export interface CriterionInput {
  criterion: Criterion;
  verdicts: RoundVerdicts;
  /** What a person recorded about open points of the verdict that counts. */
  answers?: PointAnswer[];
  /** The verdict that counts was given under the rule before #965, when what lay outside the scope left a criterion open, and could be a part of the page itself. */
  outsideHeldOpen?: boolean;
  procedure: CriterionResult["procedure"];
  provenance: CriterionResult["provenance"];
  /** Open points about candidates other rounds passed on to this criterion that no verdict of it ruled on (`unruledCrossPoints`), also when it failed or is not in the run. */
  unruledNl?: string[];
  /** Candidates this criterion and another passed on to each other (`crossLoops`): no open point, but kept with the criterion. */
  loops?: CrossLoop[];
  /** A round of this criterion was given up on for a storing of the model, and no round after it gave a verdict. */
  outage?: boolean;
  /** The labels of the documents under the exemption for old office files, each with its date: a finding on nothing else does not count (#964). */
  exemptDocuments?: ExemptDocuments;
  /** Those documents and the old ones that the owner said are needed: a finishing round may have left the findings on both out. */
  oldDocuments?: ExemptDocuments;
  /** Moved findings that stand at this criterion because no round of the criterion they were moved to decided on them (`strandedFindings`, #817). */
  stranded?: { finding: Finding; move: FindingMove }[];
  /** What a person withdrew or adjusted at this criterion (#339). */
  adjustments?: Adjustments;
}

const normalise = (text: string): string => text.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * The identifier of a finding: its criterion and a short hash of its place. With `byTitle`, the title is
 * part of the hash too, for findings of one criterion that share a place but are different defects.
 */
export function findingId(sitePrefix: string, criterion: string, finding: Finding, byTitle = false): string {
  const place = finding.component ? normalise(finding.component) : normalise(finding.locations[0]?.where ?? finding.titleNl);
  const anchor = byTitle ? `${place}\u0000${normalise(finding.titleNl)}` : place;
  return `${sitePrefix}-${criterion}-${stableId("x", criterion, anchor).slice(2, 6)}`;
}

const samePoint = (a: string, b: string): boolean => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

/**
 * What the answers of a person make of a verdict that was left open. A point that a person
 * found failing fails the criterion, like a finding does, whatever else is open. Otherwise the
 * criterion is settled only when every open point has an answer: then it passes, or is not
 * applicable when every answer says so. Until then it stays open with the points that are left.
 * What lies outside the scope needs no answer: it holds nothing open. In a verdict from before that rule
 * (`outsideHeldOpen`) it does: there it could be a window of the page itself that loep kept out.
 */
export function applyAnswers(missingNl: string[], answers: PointAnswer[], outsideHeldOpen = false): { outcome: Outcome; remainingNl: string[]; counted: PointAnswer[] } {
  const counted = answers.filter((answer) => missingNl.some((point) => samePoint(point, answer.pointNl)));
  const remainingNl = missingNl.filter((point) => !counted.some((answer) => samePoint(point, answer.pointNl)));
  if (counted.some((answer) => answer.outcome === "failed")) return { outcome: "failed", remainingNl, counted };
  if (remainingNl.some((point) => outsideHeldOpen || holdsOpen(point)) || counted.length === 0) return { outcome: "cantTell", remainingNl, counted };
  return { outcome: counted.every((answer) => answer.outcome === "inapplicable") ? "inapplicable" : "passed", remainingNl, counted };
}

const rolesNl = (answers: PointAnswer[]): string => [...new Set(answers.map((answer) => answer.role))].join(", ");

/**
 * The only place where a criterion gets its outcome. The verdict of the verifier counts, and
 * that of the judge is not enough on its own. Where the evaluation itself left the question
 * open, the verdict of the finishing round takes its place; the earlier one is kept. Where a
 * verdict is still open, the answers of a person to its open points can settle it; that is
 * said with the outcome, because no instrument stands behind it.
 */
export function resolveCriterion(input: CriterionInput, sitePrefix: string): CriterionResult {
  const { criterion, verdicts } = input;
  const verified = verdicts.final;
  const finish = verdicts.finish ?? null;
  const exempt = (finding: Pick<Finding, "locations" | "pagesAffected">): boolean => onlyOnExempt(finding, input.exemptDocuments);
  // The verdict of an agent that counts: the finishing round's when there is one.
  const given = finish ?? verified;
  // The same after what a person withdrew or adjusted (#339): that is what the outcome follows from.
  const final = given ? adjustedVerdict(given, input.adjustments, exempt) : null;
  const adjustment = given ? (input.adjustments?.outcome ?? null) : null;
  // A finding under the exemption counts for nothing as it is; a withdrawal of it holds again once its document counts.
  const withdrawalOf = (finding: Omit<Finding, "owner">): AdjustedBy | undefined => (exempt(finding) ? undefined : input.adjustments?.withdrawals.get(findingFingerprint(finding)));
  /** Every finding that failed the criterion was withdrawn: nobody established anything about what is left. */
  const emptied = !adjustment && given?.outcome === "failed" && final?.outcome === "cantTell";
  const answered = final?.outcome === "cantTell" ? applyAnswers(final.missingNl ?? [], input.answers ?? [], input.outsideHeldOpen) : null;
  const byPerson = answered !== null && answered.outcome !== "cantTell";
  // A verdict that fails on nothing but documents under the exemption gives no outcome: nobody looked whether the rest passes (#964).
  const spared = failsOnlyOnExempt(final, input.exemptDocuments) ? final : null;
  // The finishing round that then judged the rest left those findings out. They stay with the criterion, and count when the owner says the document is needed.
  const carried = finish && verified && failsOnlyOnExempt(verified, input.oldDocuments ?? input.exemptDocuments) ? verified.findings.map((finding) => ({ ...finding, ...(finding.key ? { key: `${CARRIED_KEY}${finding.key}` } : {}) })) : [];
  const reached: CriterionOutcome = byPerson ? answered.outcome : spared ? "cantTell" : (final?.outcome ?? "untested");
  // A pass next to a candidate another criterion passed on and nobody ruled on is no pass: that place was not looked at.
  // Every other outcome keeps it among its points: an open criterion so it does not read as one that only waits for a person,
  // a failed one or one outside the run so the defect another round saw does not vanish from the report.
  const unruled = input.unruledNl ?? [];
  // A moved finding nobody took over is a finding like any other: it fails the criterion it stands at (#817).
  const stranded = input.stranded ?? [];
  const strandedHere = stranded.filter((entry) => !exempt(entry.finding) && !withdrawalOf(entry.finding));
  const kept = (strandedHere.length > 0 || carried.some((finding) => !exempt(finding) && !withdrawalOf(finding))) && reached !== "failed";
  const undone = !kept && unruled.length > 0 && (reached === "passed" || reached === "inapplicable");
  const outcome: CriterionOutcome = kept ? "failed" : undone ? "cantTell" : reached;
  const beforeFinish = verified ?? verdicts.a;
  // The verifier had turned an approval around on another reading of one picture, and the finishing round was the third to look (`disputedPictures`).
  const thirdReader = finish !== null && verified?.outcome === "failed" && carried.length === 0;
  const byWatch = byPerson && answered.counted.every((answer) => answer.instrument === true);
  const established: Established | null = !final
    ? null
    : byWatch
      ? {
          by: "sessionWatch",
          noteNl: "Vastgesteld door de meting van de sessieduur: het oordeel liet de duur van de sessie achter de inlog open, en een meting die een tweede inlog met rust liet, heeft die vastgesteld. De uitkomst staat in bijlage A.",
          before: beforePerson(given!, finish !== null),
        }
      : byPerson
      ? {
          by: "person",
          noteNl: `Vastgesteld door een persoon, niet door een instrument (functie: ${rolesNl(answered.counted)}). ${
            emptied ? "Een persoon liet eerder elke bevinding bij dit criterium vervallen; wat daarna is nagegaan" : adjustment ? "Een persoon zette het oordeel eerder open; het antwoord daarop" : `Het onderzoek liet ${answered.counted.length === 1 ? "één punt" : `${answered.counted.length} punten`} open; het antwoord daarop`
          } staat in bijlage A.`,
          before: beforePerson(given!, finish !== null),
        }
      : adjustment
      ? {
          by: "person",
          noteNl: `Bijgesteld door een persoon, niet door een instrument (functie: ${adjustment.role}; ${PARTY_NL[adjustment.party]}). De reden staat in bijlage A.`,
          before: beforePerson(given!, finish !== null),
        }
      : emptied
      ? {
          by: finish ? "finishing" : "verification",
          noteNl: "Niet meer vastgesteld: een persoon liet elke bevinding bij dit criterium vervallen. Of de site verder voldoet, heeft het onderzoek niet nagegaan.",
          before: beforePerson(given!, finish !== null),
        }
      : finish
        ? {
            by: "finishing",
            // A criterion that is still open after the finishing round was not established by it: the note says it stayed open.
            noteNl: thirdReader
              ? `${finish.outcome === "cantTell" ? "Niet vastgesteld" : "Vastgesteld in een aanvullende meting"}: de eerste beoordelaar en de controle zagen in hetzelfde beeld iets anders, en een derde beoordelaar heeft het vergroot bekeken${finish.outcome === "cantTell" ? ", maar kon het ook niet met zekerheid zien. Wat open bleef, staat bij het criterium" : ". Daarna is het oordeel niet nog eens gecontroleerd"}.`
              : finish.outcome === "cantTell"
                ? `Ook na een aanvullende meting niet vastgesteld: ${beforeFinish ? "het oordeel bleef eerst open door een beperking van het onderzoek, en een aparte beoordelaar heeft daarna gemeten wat ontbrak" : "de eerste beoordeling leverde geen geldig oordeel, en een aparte beoordelaar heeft daarna zelf gemeten"}, maar kon het criterium niet beoordelen. Wat open bleef, staat bij het criterium.`
                : carried.length > 0
                  ? "Vastgesteld in een aanvullende meting: het eerdere oordeel rustte alleen op documenten onder de uitzondering voor oude kantoorbestanden, en een aparte beoordelaar heeft daarna de rest beoordeeld. Daarna is het oordeel niet nog eens gecontroleerd."
                : beforeFinish
                  ? `Vastgesteld in een aanvullende meting: het oordeel bleef eerst open door een beperking van het onderzoek, en een aparte beoordelaar heeft daarna gemeten wat ontbrak. Daarna is het oordeel niet nog eens gecontroleerd${finish.outcome === "failed" ? "; elke bevinding is twee keer vastgelegd, de tweede keer vanaf een verse pagina" : ""}.`
                  : "Vastgesteld in een aanvullende meting: de eerste beoordeling leverde geen geldig oordeel. Daarna is het oordeel niet nog eens gecontroleerd.",
            ...(finish.finish?.coverageNl ? { coverageNl: finish.finish.coverageNl } : {}),
            ...(verdicts.finishBefore
              ? { before: { roundNl: "vorige aanvullende meting", outcome: verdicts.finishBefore.outcome, summaryNl: verdicts.finishBefore.summaryNl, missingNl: verdicts.finishBefore.missingNl ?? [] } }
              : beforeFinish
                ? { before: { roundNl: verified ? "controle" : "eerste beoordeling", outcome: beforeFinish.outcome, summaryNl: beforeFinish.summaryNl, missingNl: beforeFinish.missingNl ?? [] } }
                : {}),
          }
        : { by: "verification", noteNl: "Vastgesteld bij de controle: een tweede beoordelaar heeft het oordeel van de eerste beoordeling nagegaan." };
  const [principleKey, guidelineKey] = [criterion.id.split(".")[0]!, criterion.id.split(".").slice(0, 2).join(".")];
  const used = new Set<string>();
  // The moved findings come after those of the verdict, so a finding keeps its place next to the verdict it came from.
  // A withdrawn finding is among them, so every other one keeps the identifier it had.
  const failedFindings = [...(given?.outcome === "failed" ? given.findings : []), ...carried, ...stranded.map((entry) => entry.finding)];
  const ownCount = failedFindings.length - stranded.length;
  const byPlace = failedFindings.map((finding) => findingId(sitePrefix, criterion.id, finding));
  const every: ReportFinding[] = failedFindings.map((finding, index) => {
    // Two findings in the same place are different defects: the title tells them apart, so neither reads as
    // the other one repeated. A suffix is left only for findings that share their title as well.
    const shared = byPlace.filter((id) => id === byPlace[index]).length > 1;
    const base = shared ? findingId(sitePrefix, criterion.id, finding, true) : byPlace[index]!;
    let id = base;
    for (let suffix = 2; used.has(id); suffix++) id = `${base}-${suffix}`;
    used.add(id);
    // A judge may leave out an optional field; the report relies on every field being there.
    if (index < ownCount) return { ...finding, component: finding.component ?? null, id, criterion: criterion.id };
    // A moved finding keeps the key it had where it was found, with that criterion before it, so it cannot pass for a finding of this verdict.
    const { move } = stranded[index - ownCount]!;
    return { ...finding, key: `${move.from}/${move.key}`, component: finding.component ?? null, id, criterion: criterion.id, moved: move };
  });
  const counting = every.filter((finding) => !exempt(finding));
  const withdrawnFindings = counting.flatMap((finding, position): ReportFinding[] => {
    // By what the round wrote: a moved or carried finding has another key here, and the same text.
    const by = withdrawalOf(finding);
    return by ? [{ ...finding, withdrawn: { position, ...by } }] : [];
  });
  const withdrawnIds = new Set(withdrawnFindings.map((finding) => finding.id));
  const findings = counting
    .filter((finding) => !withdrawnIds.has(finding.id))
    .map((finding): ReportFinding => {
      const disputed = disputedReadingsOf(finding);
      return disputed.length === 0 ? finding : { ...finding, disputedReadings: disputed.map((reading) => ({ nameNl: readingName(reading), statusNl: reading.statusNl, url: readingUrl(reading) })) };
    });
  const exemptFindings = every.filter(exempt);
  // A recommendation is kept whatever the outcome: it is never part of it.
  const recommendations: ReportRecommendation[] = (final?.recommendations ?? []).map((entry) => {
    const place = entry.component ? normalise(entry.component) : normalise(entry.locations[0]?.where ?? entry.titleNl);
    const base = `${sitePrefix}-${criterion.id}-A${stableId("x", criterion.id, "recommendation", entry.rule, place, normalise(entry.titleNl)).slice(2, 6)}`;
    let id = base;
    for (let suffix = 2; used.has(id); suffix++) id = `${base}-${suffix}`;
    used.add(id);
    return { ...entry, component: entry.component ?? null, id, criterion: criterion.id };
  });
  // A finding that stays here because the criterion it was moved to passed it back is no dropped finding.
  const keptHere = new Set(stranded.filter((entry) => entry.move.from === criterion.id).map((entry) => entry.move.key));
  const dropped = droppedFindings(verdicts.a, verified).filter((entry) => !keptHere.has(entry.key));
  // In a failed criterion a point about this investigation does not change the outcome: it is a limit (#318).
  const points = splitPoints([...(answered ? answered.remainingNl : spared ? pointsWithoutExempt(spared) : (final?.missingNl ?? [])), ...unruled], outcome);
  return {
    id: criterion.id,
    titleNl: criterion.titleNl,
    level: criterion.level,
    versions: criterion.versions,
    principle: PRINCIPLES[principleKey] ?? principleKey,
    guideline: GUIDELINES[guidelineKey] ?? guidelineKey,
    en301549: en301549Clause(criterion.id),
    understandingUrl: understandingUrl(criterion),
    outcome,
    // The rule that failed the exempt document, or a withdrawn finding, is not the rule of what is left; and a person's outcome rests on none.
    rule: spared || emptied || adjustment ? null : (final?.rule ?? null),
    // What a person established is said first: the summary of the agent was written while the question was open.
    summaryNl: `${withdrawnFindings.length > 0 ? `${withdrawnNoteNl(withdrawnFindings.length, findings.length)} ` : ""}${exemptFindings.length > 0 && outcome !== "failed" ? `${exemptNoteNl(exemptFindings, input.exemptDocuments!)} ` : ""}${
      kept
        ? `${strandedHere.length > 0 ? strandedSummaryNl(strandedHere.map((entry) => entry.move)) : NEEDED_SUMMARY_NL} Het oordeel zonder ${strandedHere.length === 1 ? "die bevinding" : "die bevindingen"} was ${OUTCOME_LABEL[reached].toLowerCase()}: ${final!.summaryNl}`
        : undone
          ? `Niet vastgesteld: ${unruled.length === 1 ? "een waarneming die een andere beoordelaar doorgaf, is" : `${unruled.length} waarnemingen die een andere beoordelaar doorgaf, zijn`} door niemand beoordeeld. Het oordeel zonder die ${unruled.length === 1 ? "waarneming" : "waarnemingen"} was ${OUTCOME_LABEL[reached].toLowerCase()}: ${final!.summaryNl}`
          : spared
            ? `Of de rest van de site voldoet, is niet nagegaan. Het oordeel met wat niet meetelt erbij was ${OUTCOME_LABEL.failed.toLowerCase()}: ${spared.summaryNl}`
            : adjustment && !byPerson
              ? `Een persoon heeft het oordeel bijgesteld van ${OUTCOME_LABEL[adjustment.from].toLowerCase()} naar ${OUTCOME_LABEL[adjustment.to].toLowerCase()}. Dit is niet vastgesteld door een instrument. Het onderzoek zelf schreef: ${final!.summaryNl}`
            : byPerson
              ? `Een persoon heeft vastgesteld: ${OUTCOME_LABEL[outcome].toLowerCase()}. Dit is vastgesteld door een persoon, niet door een instrument. ${emptied || adjustment ? "Het onderzoek zelf schreef" : "Het onderzoek zelf kwam niet verder dan"}: ${final!.summaryNl}`
              : (final?.summaryNl ?? (input.outage ? `Voor dit criterium is geen eindoordeel vastgesteld: ${OUTAGE_NL.toLowerCase()}` : "Voor dit criterium is geen eindoordeel vastgesteld."))
    }`,
    observations: final?.observations ?? [],
    findings,
    ...(exemptFindings.length > 0 ? { exemptFindings } : {}),
    ...(withdrawnFindings.length > 0 ? { withdrawnFindings } : {}),
    ...(adjustment ? { adjustment } : {}),
    ...(recommendations.length > 0 ? { recommendations } : {}),
    missingNl: points.openNl,
    ...(points.limitsNl.length > 0 ? { limitsNl: points.limitsNl } : {}),
    ...(outcome === "cantTell" && final?.nothingFound ? { nothingFound: { coverageNl: final.nothingFound.coverageNl } } : {}),
    rounds: { a: verdicts.a?.outcome ?? null, b: null, final: verified?.outcome ?? null, ...(finish ? { finish: finish.outcome } : {}) },
    ...(established ? { established } : {}),
    ...(answered && answered.counted.length > 0 ? { answers: answered.counted } : {}),
    agreement: "onvolledig",
    challengeNl: verified?.verification?.attackNl ?? null,
    droppedNl: dropped.map(droppedLine),
    ...(verified?.verification ? { dropped } : {}),
    procedure: input.procedure,
    provenance: input.provenance,
    ...(input.outage && !byPerson ? { outage: true as const } : {}),
    ...(input.loops && input.loops.length > 0 ? { crossLoops: input.loops } : {}),
  };
}

/** The verdict of the agents that a person changed or finished, as the report keeps it next to the outcome. */
const beforePerson = (given: Verdict, finished: boolean): NonNullable<Established["before"]> => ({ roundNl: finished ? "aanvullende meting" : "controle", outcome: given.outcome, summaryNl: given.summaryNl, missingNl: given.missingNl ?? [] });

/** Said first at a criterion with a withdrawn finding: the summary after it was written while the finding stood, and may still name it. */
const withdrawnNoteNl = (withdrawn: number, left: number): string =>
  `Een persoon liet ${withdrawn === 1 ? "één bevinding" : `${withdrawn} bevindingen`} bij dit criterium vervallen${left > 0 ? `; ${left === 1 ? "één bevinding blijft" : `${left} bevindingen blijven`} staan` : ""}. De reden staat in bijlage A. Wat hierna komt, is geschreven toen ${withdrawn === 1 ? "die bevinding nog meetelde" : "die bevindingen nog meetelden"}.`;

/** Before the key of a finding of the verifier that stands next to the verdict of a finishing round: the two rounds number their findings apart. */
export const CARRIED_KEY = "controle/";

/** Said first when a finding of the verifier counts again after a finishing round judged the criterion without it. */
const NEEDED_SUMMARY_NL = "Voldoet niet: de controle vond een gebrek in een document dat volgens de eigenaar nodig is voor een lopend proces.";

/** What does not count, said before the outcome of a criterion that does not fail on it. */
function exemptNoteNl(findings: ReportFinding[], exempt: ExemptDocuments): string {
  const labels = [...new Set(findings.flatMap((finding) => finding.locations.map((location) => location.page)))].sort();
  const documents = labels.map((label) => `${label}, ${dayNl(exempt.get(label)!)}`).join("; ");
  return `${findings.length === 1 ? "Eén bevinding telt" : `${findings.length} bevindingen tellen`} niet mee: ${findings.length === 1 ? "ze staat" : "ze staan"} alleen op ${labels.length === 1 ? "een document" : "documenten"} van voor ${EXEMPTION_DATE_NL} (${documents}), en de wet zondert zulke bestanden uit als ze niet nodig zijn voor een lopend proces.`;
}

const dayNl = (iso: string): string => new Intl.DateTimeFormat("nl-NL", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(iso));

/** Why a criterion fails on moved findings alone (#817): a round of the criterion they were moved to passed them back. What its own verdict said comes after this. */
function strandedSummaryNl(moves: FindingMove[]): string {
  const one = moves.length === 1;
  const to = [...new Set(moves.map((move) => move.to))].join(" en ");
  return `Voldoet niet: de controle plaatste ${one ? "een bevinding" : `${moves.length} bevindingen`} bij ${to}, en een ronde van ${to} gaf ${one ? "die" : "ze"} terug. ${one ? "Ze blijft" : "Ze blijven"} daarom een bevinding bij dit criterium.`;
}

/** A measurement of one version of loep as a whole, as `validatie/versies/<version>.json` has it. */
export interface VersionAccuracy {
  version: string;
  /** The date of the measurement, as YYYY-MM-DD. */
  measuredAt: string;
  /** What the outcomes were compared with: the judgment of a human expert, the key of the test site. */
  againstNl: string;
  /** What came out, in a sentence or two, with numbers. */
  resultNl: string;
  /** What the measurement ran on. Absent in the files and evaluations from before this was kept (#794). */
  agent?: string;
  model?: string;
  /** The model read a number in a picture before the measurement. Absent when nobody checked that (#799). */
  images?: true;
}

/** What the report says when this version was never measured as a whole. */
export const VERSION_NOT_MEASURED_NL = "Deze versie van loep is niet vergeleken met het oordeel van een menselijke deskundige, en is niet als geheel gemeten op de testsite.";

/** The sentence about how accurate this version of loep is, for the report. */
export function versionAccuracyNl(accuracy: VersionAccuracy | null | undefined, dateNl: (iso: string) => string, judgedOn?: JudgedOn[] | null): string {
  if (!accuracy) return VERSION_NOT_MEASURED_NL;
  const { version, measuredAt, againstNl, resultNl, agent, model, images } = accuracy;
  const measured = agent === undefined || model === undefined ? null : { agent, model, ...(images === true ? { images } : {}) };
  const withNl = measured === null ? "" : ` met ${measuredWithNl(measured)}`;
  const text = `Deze versie van loep (${version}) is het laatst als geheel gemeten op ${dateNl(measuredAt)}${withNl}, tegen ${againstNl.replace(/\.$/, "")}. Uitkomst: ${resultNl}`;
  // An evaluation from before this was kept says what it always said: its report may be signed.
  if (measured === null && judgedOn === undefined) return text;
  return `${text}${/[.!?]$/.test(resultNl.trimEnd()) ? "" : "."} ${comparedWithMeasurementNl(measured, judgedOn ?? null)}`;
}

/** The problems of a file `validatie/versies/<version>.json`; empty when it can be shown. */
export function versionAccuracyProblems(value: unknown, version: string): string[] {
  if (value === null || typeof value !== "object") return ["not a JSON object"];
  const entry = value as Record<string, unknown>;
  const problems: string[] = [];
  if (entry.version !== version) problems.push(`version must be "${version}", the name of the file`);
  if (typeof entry.measuredAt !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(entry.measuredAt)) problems.push("measuredAt must be a date as YYYY-MM-DD");
  for (const key of ["againstNl", "resultNl"]) if (typeof entry[key] !== "string" || (entry[key] as string).trim().length < 10) problems.push(`${key} must say it in a sentence`);
  return problems;
}

/**
 * What a measurement has to say about what it ran on before a version can be released with it. The files of
 * earlier versions do not say it, and `evaluate` can still meet one: the report then says that it is unknown.
 */
export function measuredWithProblems(value: unknown): string[] {
  const entry = (value !== null && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return ["agent", "model"].filter((key) => typeof entry[key] !== "string" || (entry[key] as string).trim() === "").map((key) => `${key} must say what was measured with, as in the backlog of the measurement`);
}

/** A release also needs that the model saw images in the measurement; earlier files do not say it. */
export const measuredImagesProblems = (value: unknown): string[] =>
  (value as { images?: unknown } | null)?.images === true ? [] : ["images must be true: the model has to read the number in a picture before the measurement, as loep doctor --probe checks"];

export interface AiGenerated {
  /** The models that drafted the verdicts, as the agents and whoever ran the evaluation gave them; nothing in the run confirms them. */
  models: string[];
  humanReview: {
    /** Where the signature of the person who stands for the report is kept, once there is one: outside the sealed evaluation. */
    signature: string;
    /** Criteria whose outcome a person established by answering an open point. */
    criteriaByPerson: string[];
  };
}

/** The mark that says the verdicts of this evaluation were drafted by a language model. */
export function aiGeneratedMark(judgment: { model: string; models?: RoleModels[] | undefined }, criteria: Pick<CriterionResult, "id" | "established">[]): AiGenerated {
  const models = [judgment.model, ...(judgment.models ?? []).flatMap((role) => role.models.map((entry) => entry.model))].filter((model) => model.trim() !== "" && model !== MODEL_UNKNOWN);
  return {
    models: [...new Set(models)].sort(),
    humanReview: { signature: "signed/signature.json", criteriaByPerson: criteria.filter((criterion) => criterion.established?.by === "person").map((criterion) => criterion.id) },
  };
}

/** What the report says of a criterion whose verdict did not come because the model was not there. */
export const OUTAGE_NL = "De beoordeling is door een storing van het model niet gedaan.";

/** How long a quote from a verdict may be in a limitation of the evaluation. */
export const QUOTE_LIMIT = 220;

/** The start of a text to quote: whole words, with an ellipsis when the text goes on. */
export function quoteStart(text: string, limit = QUOTE_LIMIT): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  return endAtWord(trimmed.slice(0, limit + 1));
}

/** A text cut off at a fixed length, ended at the last whole word, with an ellipsis. */
function endAtWord(cut: string): string {
  const end = cut.lastIndexOf(" ");
  return `${(end > cut.length / 2 ? cut.slice(0, end) : cut.slice(0, -1)).replace(/[\s,;:.]+$/, "")}…`;
}

/**
 * An evaluation from before quotes were cut at a word has a quote cut off in the middle of one.
 * A quote of exactly the limit was cut there; it ends at its last whole word instead.
 */
export function closeCutQuote(limitation: string): string {
  const opening = 'Dit moet worden nagekeken: "';
  const start = limitation.lastIndexOf(opening);
  if (start === -1 || !limitation.endsWith('"')) return limitation;
  const quote = limitation.slice(start + opening.length, -1);
  return quote.length === QUOTE_LIMIT ? `${limitation.slice(0, start + opening.length)}${endAtWord(quote)}"` : limitation;
}

/**
 * The open criteria of an evaluation, split by what they wait for: the owner (a person, a choice,
 * or a declared test environment so that the run may send), or the evaluation itself. A point
 * "versturen niet toegestaan" is the owner's: the run measured all it was allowed to.
 */
export function openCriteria(criteria: Pick<CriterionResult, "id" | "outcome" | "missingNl">[]): { owner: string[]; evaluation: string[] } {
  const open = criteria.filter((criterion) => criterion.outcome === "cantTell" || criterion.outcome === "untested");
  // One point about the evaluation itself is enough: then the evaluation is what the criterion waits for.
  const own = (criterion: (typeof open)[number]): boolean => criterion.outcome === "untested" || criterion.missingNl.length === 0 || criterion.missingNl.some((point) => openPoint(point).kind?.reader !== "owner");
  return { owner: open.filter((criterion) => !own(criterion)).map((criterion) => criterion.id), evaluation: open.filter(own).map((criterion) => criterion.id) };
}

/**
 * The open points in criteria that already fail, counted per kind. `openCriteria` leaves these criteria
 * out, because the outcome is settled; what a point is about was still not established. Null when there are none.
 */
export function openPointsInFailedNl(criteria: Pick<CriterionResult, "id" | "outcome" | "missingNl" | "versions">[]): string | null {
  const failed = criteria.filter((criterion) => criterion.outcome === "failed" && criterion.missingNl.length > 0);
  if (failed.length === 0) return null;
  const kinds = new Map<string, number>();
  for (const point of failed.flatMap((criterion) => criterion.missingNl)) {
    const kind = openPoint(point).kind?.prefix ?? "zonder soort";
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
  }
  const total = [...kinds.values()].reduce((sum, count) => sum + count, 0);
  const perKind = [...kinds].map(([kind, count]) => `${count} keer "${kind}"`).join(", ");
  return `open binnen een afgekeurd criterium: ${total} ${total === 1 ? "punt" : "punten"} bij ${idsAcrossVersionsNl(failed.map((criterion) => criterion.id), criteria)} (${perKind}). De afkeuring blijft staan, maar wat deze punten noemen is niet vastgesteld.`;
}

/**
 * Criterion ids for a list that counts across WCAG 2.1 and 2.2 together: an id in only one of
 * the two says which, so a count per version elsewhere in the report adds up. "2.5.2, 3.3.8
 * alleen in WCAG 2.2, 4.1.1 alleen in WCAG 2.1".
 */
export function idsAcrossVersionsNl(ids: string[], criteria: Pick<CriterionResult, "id" | "versions">[]): string {
  const versions = new Map(criteria.map((criterion) => [criterion.id, criterion.versions]));
  return ids
    .map((id) => {
      const own = versions.get(id) ?? [];
      return own.length === 1 ? `${id} alleen in WCAG ${own[0]}` : id;
    })
    .join(", ");
}

export function summarise(criteria: CriterionResult[]): Evaluation["summary"] {
  const count = (version: WcagVersion): Evaluation["summary"][WcagVersion] => {
    const relevant = criteria.filter((criterion) => criterion.versions.includes(version));
    const tally = { passed: 0, failed: 0, inapplicable: 0, cantTell: 0, untested: 0, total: relevant.length };
    for (const criterion of relevant) tally[criterion.outcome]++;
    return tally;
  };
  return { "2.1": count("2.1"), "2.2": count("2.2") };
}

export function allCriteriaSorted(): Criterion[] {
  return [...CRITERIA].sort((a, b) => compareCriterionIds(a.id, b.id));
}

/** Hash of everything that was evaluated, excluding the signature that refers to it. */
/** The name of the toolbox, as a report says where it came from. */
export const TOOL_NAME = "loep";
/** What a run from before 0.1.3 wrote as commit when the toolbox did not run from a git repository. */
const NO_COMMIT = "no commit yet";

/** The commit the toolbox ran from, or null when that is not known. Reads the placeholder of older runs as not known too. */
export function knownCommit(toolbox: { commit?: string | null } | null | undefined): string | null {
  const commit = toolbox?.commit;
  return commit && commit !== NO_COMMIT ? commit : null;
}

/** Whether the code that ran differs from its commit. Without a known commit there is nothing to differ from. */
export function changedSinceCommit(toolbox: { commit?: string | null; dirty?: boolean } | null | undefined): boolean {
  return knownCommit(toolbox) !== null && toolbox?.dirty === true;
}

/**
 * The toolbox and its version behind an evaluation: "loep 0.0.1". With the commit: "loep 0.0.1, commit 187eeba4c2d1".
 * A toolbox that did not run from a git repository has no commit to name, so the version stands alone.
 */
export function madeWith(evaluation: Evaluation, withCommit = false): string {
  return toolboxLabel(evaluation.toolchain.toolbox, withCommit);
}

function toolboxLabel(toolbox: Manifest["toolbox"], withCommit: boolean): string {
  const commit = knownCommit(toolbox);
  if (!withCommit || commit === null) return `${TOOL_NAME} ${toolbox.version}`;
  return `${TOOL_NAME} ${toolbox.version}, commit ${commit.slice(0, 12)}${changedSinceCommit(toolbox) ? " met niet vastgelegde wijzigingen" : ""}`;
}

/** "loep 0.10.0+unreleased, commit 886b74a15776" for the code that measured the sweep of a copy made with `variant`; null when the evaluation has no such copy. */
export function sweepMadeWith(evaluation: Evaluation): string | null {
  return evaluation.sweepToolchain ? toolboxLabel(evaluation.sweepToolchain.toolbox, true) : null;
}

export function evaluationHash(evaluation: Evaluation): string {
  const { signature: _signature, ...content } = evaluation;
  return sha256(JSON.stringify(content));
}

/** A, B and C are statuses of the model statement; "geen" means the evaluation cannot carry a status yet. The toolbox computes no status D. */
export type ComplianceStatus = "A" | "B" | "C" | "geen";

/**
 * The status the Dutch model statement allows for this evaluation, judged strictly.
 * Status A and B both require that the evaluation covers every requirement. A criterion
 * that could not be determined is not covered, so the honest status is then C: first
 * measures taken, further evaluation planned.
 */
export function complianceStatus(evaluation: Evaluation, version: WcagVersion): { status: ComplianceStatus; reasonNl: string } {
  const tally = evaluation.summary[version];
  if (!evaluation.signature) return { status: "geen", reasonNl: "Het rapport is een concept: niemand heeft ervoor getekend." };
  if (tally.untested > 0) return { status: "geen", reasonNl: `${tally.untested} criteria zijn niet beoordeeld; het onderzoek dekt niet alle eisen.` };
  if (tally.cantTell > 0) {
    // Not fully measured without a deviation is still open: it changes nothing about the status, only what the reader is told.
    const partly = evaluation.criteria.filter((criterion) => criterion.versions.includes(version) && criterion.outcome === "cantTell" && criterion.nothingFound).length;
    const split = partly === 0 ? "" : partly === tally.cantTell ? " Bij al deze criteria is geen afwijking gevonden, maar is niet alles gemeten." : ` Bij ${partly} daarvan is geen afwijking gevonden, maar is niet alles gemeten; bij ${tally.cantTell - partly} is de vraag echt open.`;
    return {
      status: "C",
      reasonNl: `Bij ${tally.cantTell} criteria kon niet worden vastgesteld of eraan is voldaan.${split} Het onderzoek dekt daardoor nog niet alle eisen. Status A en B zijn pas mogelijk als die criteria alsnog zijn onderzocht; tot die tijd past status C, met aanvullend onderzoek binnen zes maanden.`,
    };
  }
  if (tally.failed === 0) return { status: "A", reasonNl: "Aan alle criteria is aantoonbaar voldaan." };
  return { status: "B", reasonNl: `${tally.failed} criteria zijn niet gehaald. Status B vraagt per afwijking een maatregel met een datum.` };
}

/**
 * Give a finding the identifier it had in the previous evaluation when it is the same
 * finding: `same` links each finding to the earlier one at the same place under the same
 * criterion (see `matchFindings`). The wording comes from a language model and differs from
 * run to run; the identifier is what tickets and commits refer to, so it has to stay.
 */
export function carryFindingIds(criteria: CriterionResult[], same: Map<ReportFinding, ReportFinding>): { carried: number; fresh: number } {
  let carried = 0;
  let fresh = 0;
  for (const criterion of criteria) {
    for (const finding of criterion.findings) {
      const earlier = same.get(finding);
      if (earlier) {
        finding.id = earlier.id;
        carried++;
      } else fresh++;
    }
    // A new finding must not collide with an identifier that was carried over.
    const used = new Set(criterion.findings.filter((finding) => same.has(finding)).map((finding) => finding.id));
    for (const finding of criterion.findings.filter((entry) => !same.has(entry))) {
      let id = finding.id;
      for (let suffix = 2; used.has(id); suffix++) id = `${finding.id}-${suffix}`;
      finding.id = id;
      used.add(id);
    }
  }
  return { carried, fresh };
}

/** The name of a trial as `evaluate --trial` takes it: one word of small letters, digits and hyphens. It comes on the sheet of the run (#925). */
export const TRIAL_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
