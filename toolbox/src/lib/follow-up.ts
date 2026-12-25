import { signatureIsCurrent } from "../commands/sign.ts";
import { loadDecisions, type DecisionFile } from "./decisions.ts";
import { compareEvaluations } from "./difference.ts";
import { evaluationHash, type Evaluation } from "./evaluation.ts";
import { defectsNow, roundOf, type History, type HistoryDefect } from "./history.ts";
import { comparable, methodReasonsNl } from "./rounds.ts";

/** The history of `current`, with `earlier` as the round before it and the decisions recorded in the run of that round. */
export function historyOf(current: Evaluation, earlier: Evaluation, decisions: DecisionFile[]): History {
  const difference = compareEvaluations(earlier, current);
  const now = new Map(difference.remained.map((item) => [item.previousId!, item.id]));
  const gone = new Map(difference.resolved.map((item) => [item.id, item.examinedNl!]));
  const before = earlier.history ? defectsNow(earlier, earlier.history) : null;
  const items = (earlier.defects ?? earlier.criteria.flatMap((criterion) => criterion.findings).map((finding) => ({ id: finding.id, titleNl: finding.titleNl, mainCriterion: finding.criterion, severity: finding.severity, findingIds: [finding.id] }))).map((defect): HistoryDefect => {
    const decided = decisions.find((entry) => entry.defect.id === defect.id);
    const foundAgain = defect.findingIds.flatMap((id) => now.get(id) ?? []);
    return {
      id: defect.id,
      titleNl: defect.titleNl,
      criterion: defect.mainCriterion,
      severity: defect.severity,
      foundAt: before?.get(defect.id)?.map((entry) => entry.foundAt).sort()[0] ?? earlier.evaluatedAt,
      decision: decided ? { kind: decided.decision, date: decided.date } : null,
      findings: defect.findingIds.length,
      foundAgain,
      goneNl: foundAgain.length > 0 ? null : [...new Set(defect.findingIds.flatMap((id) => gone.get(id) ?? []))].join("; "),
    };
  });
  return {
    rounds: [...(earlier.history?.rounds ?? []), roundOf(earlier, earlier.history?.reasonsNl ?? [])],
    reasonsNl: methodReasonsNl(comparable(current), comparable(earlier)),
    weighed: earlier.weighing?.status === "applied",
    defects: items,
    freshNl: Object.fromEntries(difference.fresh.map((item) => [item.id, item.examinedNl!])),
  };
}

/**
 * Name the earlier evaluation in the one that follows it up, with its history. Only a signed one:
 * nobody can look up a concept. The decisions stand next to it, in the run it is from.
 */
export async function keepEarlierRound(evaluation: Evaluation, earlier: Evaluation, earlierRun: string): Promise<void> {
  if (!signatureIsCurrent(earlier)) return;
  evaluation.followsUp = { evaluatedAt: earlier.evaluatedAt, sha256: evaluationHash(earlier), signedAt: earlier.signature!.signedAt };
  evaluation.history = historyOf(evaluation, earlier, (await loadDecisions(earlierRun, earlier.defects)).decisions);
}
