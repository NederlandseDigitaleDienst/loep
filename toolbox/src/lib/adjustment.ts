import { existsSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, readJson, sha256 } from "./canonical.ts";
import type { Defect } from "./defects.ts";
import type { Evaluation, ReportFinding } from "./evaluation.ts";
import type { RecordedVia } from "./recorded.ts";
import type { Finding, Outcome, Verdict } from "./verdict.ts";

/*
 * What a person changes about a judgment before the report is signed (#339): a finding that turns
 * out to be wrong is withdrawn, or an outcome without findings is adjusted. The verdicts of the
 * agents stay as they are, and so does the finding: it stands with its criterion as withdrawn, with
 * who did it and why. What this file decides is what is left of the outcome without it.
 */

/** Where the adjustments of a run are kept: one file per criterion, under the seal, with the name of who made them. */
export const ADJUSTMENTS_DIR = "bijstellingen";
export const adjustmentsFile = (criterion: string): string => join(ADJUSTMENTS_DIR, `${criterion}.json`);

/** Whether the person belongs to the owner of the site: a reader weighs a withdrawal by the owner differently. */
export const PARTIES = ["owner", "other"] as const;
export type Party = (typeof PARTIES)[number];
export const PARTY_NL: Record<Party, string> = { owner: "hoort bij de eigenaar van de site", other: "hoort niet bij de eigenaar van de site" };

export const ADJUSTABLE_OUTCOMES = ["passed", "failed", "inapplicable", "cantTell"] as const satisfies readonly Outcome[];

/** Who changed something, why, and what they went through to know it. Without the name: an evaluation, and so a report, carries the role. */
export interface AdjustedBy {
  reasonNl: string;
  /** What the person checked. */
  didNl: string;
  role: string;
  party: Party;
  adjustedAt: string;
  recordedVia: RecordedVia;
}

/** What stands with a finding that was withdrawn. */
export interface Withdrawal extends AdjustedBy {
  /** The place the finding had among those of its criterion that count, from 0, so the grouping and the weighing can be laid against the findings they were made for. */
  position: number;
}

export interface OutcomeAdjustment extends AdjustedBy {
  from: Outcome;
  to: Outcome;
}

interface StoredBy extends AdjustedBy {
  name: string;
  /** With `recordedVia: "gesprek"`: what the person said, word for word, and the summary they confirmed. */
  confirmationNl?: string;
  summaryNl?: string;
}

/** One step of a person. The last one about a finding, or about the outcome, is the one that holds. */
export type StoredAdjustment = StoredBy &
  (
    | { kind: "finding"; state: "withdrawn" | "restored"; finding: { id: string; titleNl: string; sha256: string } }
    | { kind: "outcome"; state: "adjusted" | "restored"; from: Outcome; to: Outcome; /** The verdict it changes: an adjustment of another verdict does not count. */ verdictSha256: string }
  );

export interface AdjustmentFile {
  criterion: string;
  /** Every step, the oldest first: nothing is ever taken out. */
  adjustments: StoredAdjustment[];
}

/** The adjustments of one criterion that hold now. */
export interface Adjustments {
  /** By `findingFingerprint`. */
  withdrawals: ReadonlyMap<string, AdjustedBy>;
  outcome: OutcomeAdjustment | null;
}

/**
 * What a withdrawal belongs to: what the finding says, where, and the observations it cites. A
 * verdict given again has a finding of its own, on its own observations, and a withdrawal of the
 * earlier one says nothing about it.
 */
export const findingFingerprint = (finding: Pick<Finding, "titleNl" | "observedNl" | "locations" | "evidence">): string =>
  sha256(canonicalJson({ titleNl: finding.titleNl, observedNl: finding.observedNl, locations: finding.locations, evidence: finding.evidence }));

export async function storedAdjustments(runDir: string, criterion: string): Promise<StoredAdjustment[]> {
  const path = join(runDir, adjustmentsFile(criterion));
  return existsSync(path) ? ((await readJson<AdjustmentFile>(path)).adjustments ?? []) : [];
}

const withoutName = ({ reasonNl, didNl, role, party, adjustedAt, recordedVia }: StoredAdjustment): AdjustedBy => ({ reasonNl, didNl, role, party, adjustedAt, recordedVia });

/** The steps that hold, from all that were recorded. `countingSha256` is the hash of the verdict that counts now. */
export function standingAdjustments(stored: readonly StoredAdjustment[], countingSha256: string | null): Adjustments & { staleOutcome: boolean } {
  const withdrawals = new Map<string, AdjustedBy>();
  let last: Extract<StoredAdjustment, { kind: "outcome" }> | null = null;
  for (const entry of stored) {
    if (entry.kind === "outcome") last = entry.state === "adjusted" ? entry : null;
    else if (entry.state === "withdrawn") withdrawals.set(entry.finding.sha256, withoutName(entry));
    else withdrawals.delete(entry.finding.sha256);
  }
  const current = last !== null && last.verdictSha256 === countingSha256;
  return { withdrawals, outcome: current ? { ...withoutName(last!), from: last!.from, to: last!.to } : null, staleOutcome: last !== null && !current };
}

/** The open point of a criterion that failed only on findings a person withdrew: nobody looked whether the rest passes. A person can answer it. */
export const NOTHING_LEFT_NL = "mens nodig: elke bevinding bij dit criterium is vervallen door een persoon, en of de site verder aan dit criterium voldoet, is niet vastgesteld. Ga dat na op de pagina's van de steekproef";

/**
 * A verdict as it stands after the adjustments. A failure that lost every finding that counts is no
 * pass: the agents stopped looking for one when they found something. It stays open for a person,
 * who closes it with `answer`.
 */
export function adjustedVerdict(verdict: Verdict, adjustments: Adjustments | undefined, exempt: (finding: Finding) => boolean): Verdict {
  if (!adjustments) return verdict;
  if (adjustments.outcome) {
    const { to, reasonNl } = adjustments.outcome;
    const { nothingFound: _nothingFound, ...rest } = verdict;
    return { ...rest, outcome: to, findings: [], missingNl: [...(verdict.missingNl ?? []), ...(to === "cantTell" ? [`mens nodig: ${reasonNl}`] : [])] };
  }
  if (verdict.outcome !== "failed") return verdict;
  const left = verdict.findings.filter((finding) => exempt(finding) || !adjustments.withdrawals.has(findingFingerprint(finding)));
  if (left.length === verdict.findings.length) return verdict;
  if (left.some((finding) => !exempt(finding))) return { ...verdict, findings: left };
  return { ...verdict, outcome: "cantTell", findings: [], missingNl: [...(verdict.missingNl ?? []), NOTHING_LEFT_NL] };
}

/** Every withdrawn finding of an evaluation, in the order of the criteria. */
export const withdrawnFindings = (evaluation: Pick<Evaluation, "criteria">): ReportFinding[] => evaluation.criteria.flatMap((criterion) => criterion.withdrawnFindings ?? []);

/**
 * The evaluation with the withdrawn findings back in their places, and the defects as they were with
 * them. The grouping and the weighing were made for exactly those findings; laid against these they
 * still hold, so withdrawing a finding needs no agent to do either again. The findings are the same objects.
 */
export function withWithdrawn(evaluation: Evaluation): Evaluation {
  if (withdrawnFindings(evaluation).length === 0) return evaluation;
  const criteria = evaluation.criteria.map((criterion) => {
    if (!criterion.withdrawnFindings?.length) return criterion;
    const findings = [...criterion.findings];
    for (const finding of [...criterion.withdrawnFindings].sort((a, b) => a.withdrawn!.position - b.withdrawn!.position)) findings.splice(finding.withdrawn!.position, 0, finding);
    return { ...criterion, findings };
  });
  const defects: Defect[] | undefined = evaluation.merge?.allDefects ?? evaluation.defects;
  return { ...evaluation, criteria, ...(defects ? { defects } : {}) };
}
