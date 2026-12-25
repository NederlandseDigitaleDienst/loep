import { evaluationHash, type Evaluation } from "./evaluation.ts";
import { comparable, plural } from "./rounds.ts";
import { DECISION_LABEL_NL, type DecisionKind } from "./decisions.ts";

/**
 * The earlier rounds of a site, kept in the evaluation that follows them up. `evaluate --previous`
 * lays the two evaluations side by side with the comparison of `diff` (`follow-up.ts`) and keeps
 * what the report needs: which findings each earlier defect is now, and what was decided about it. The defects of
 * this round are not in it: findings may be merged and weighed again after `evaluate`, and their
 * history follows from their findings.
 */

export interface HistoryRound {
  evaluatedAt: string;
  sha256: string;
  madeWithNl: string;
  sample: { pages: number; populationSize: number };
  /** The outcomes for WCAG 2.2; `open` is everything without a verdict. */
  tally: { passed: number; failed: number; inapplicable: number; open: number };
  /** Null for an evaluation from before findings were merged into defects. */
  defects: number | null;
  /** Why this round did not measure the same thing as the one before it. Empty for the first round, and when it did. */
  reasonsNl: string[];
}

export interface HistoryDefect {
  /** Its identifier in the round before this one. */
  id: string;
  titleNl: string;
  criterion: string;
  severity: string;
  /** When the round was in which it was first found, as far back as the signed rounds follow each other up. */
  foundAt: string;
  /** What the organisation decided about it after the round before this one; null when nothing was recorded. */
  decision: { kind: DecisionKind; date: string | null } | null;
  /** How many findings it had then, and the identifiers of those that were found again. */
  findings: number;
  foundAgain: string[];
  /** When none was: whether this round looked at the place. */
  goneNl: string | null;
}

export interface History {
  /** The rounds before this one, the oldest first. */
  rounds: HistoryRound[];
  /** Why this round did not measure the same thing as the last of them. */
  reasonsNl: string[];
  /** Whether the severities of the round before this one came from the weighing: only then are they on one scale with a weighed evaluation. */
  weighed: boolean;
  /** The defects of the round before this one. */
  defects: HistoryDefect[];
  /** For the findings that are new: whether the round before this one looked at the place. */
  freshNl: Record<string, string>;
}

export const roundOf = (evaluation: Evaluation, reasonsNl: string[]): HistoryRound => {
  const tally = evaluation.summary["2.2"];
  return {
    evaluatedAt: evaluation.evaluatedAt,
    sha256: evaluationHash(evaluation),
    madeWithNl: comparable(evaluation).madeWithNl,
    sample: { pages: evaluation.sample.items.length, populationSize: evaluation.sample.populationSize },
    tally: { passed: tally.passed, failed: tally.failed, inapplicable: tally.inapplicable, open: tally.cantTell + tally.untested },
    defects: evaluation.defects?.length ?? null,
    reasonsNl,
  };
};

/** Per defect of an evaluation, or per finding when findings were not merged, the defects of the round before it that it was then. */
export function defectsNow(evaluation: Evaluation, history: History): Map<string, HistoryDefect[]> {
  const items = evaluation.defects ?? evaluation.criteria.flatMap((criterion) => criterion.findings).map((finding) => ({ id: finding.id, findingIds: [finding.id] }));
  return new Map(items.map((item) => [item.id, history.defects.filter((entry) => entry.foundAgain.some((id) => item.findingIds.includes(id)))] as const).filter(([, entries]) => entries.length > 0));
}

export interface HistoryDerived {
  /** One row per round, this one last: the date, the version of loep, the pages, and the counts. */
  rows: { dateNl: string; madeWithNl: string; pagesNl: string; passed: number; failed: number; inapplicable: number; open: number; defects: number | null }[];
  /** Why rounds do not measure the same thing, each with the date of the round it is about. */
  cautionsNl: string[];
  countsNl: string;
  /** The line on the card of a defect. */
  ofCard: Record<string, { textNl: string; returned: boolean }>;
  /** Defects that were decided to be solved and were found again. */
  returned: { cardId: string; titleNl: string; textNl: string }[];
  /** Defects of the round before this one that were not found again. */
  gone: { titleNl: string; criterion: string; textNl: string }[];
}

/** The history as the report shows it; null for an evaluation that follows up nothing. */
export function deriveHistory(evaluation: Evaluation, cards: { id: string; titleNl: string; severity: string; findingIds: string[] }[], date: (iso: string) => string): HistoryDerived | null {
  const { history } = evaluation;
  if (!history) return null;
  const last = history.rounds.at(-1)!;
  const then = date(last.evaluatedAt);
  const known = defectsNow(evaluation, history);
  const sameScale = history.weighed === (evaluation.weighing?.status === "applied");
  // A plain date of a decision is a day, not a moment: noon keeps it on that day in every time zone.
  const decidedNl = (entry: HistoryDefect): string => (entry.decision ? `Besluit na de ronde van ${then}: ${DECISION_LABEL_NL[entry.decision.kind].replace(/^./, (letter) => letter.toLowerCase())}${entry.decision.date ? ` (${date(`${entry.decision.date}T12:00:00.000Z`)})` : ""}.` : "");
  const solvedThen = (entry: HistoryDefect): boolean => entry.decision?.kind === "opgelost";
  const ofCard = Object.fromEntries(
    cards.map((card) => {
      const entries = known.get(card.id) ?? [];
      if (entries.length === 0) {
        const reasons = [...new Set(card.findingIds.flatMap((id) => history.freshNl[id] ?? []))];
        return [card.id, { textNl: `Nieuw sinds de ronde van ${then}${reasons.length > 0 ? `: ${reasons.join("; ")}` : ""}.`, returned: false }];
      }
      const again = entries.flatMap((entry) => entry.foundAgain).length;
      const total = entries.reduce((sum, entry) => sum + entry.findings, 0);
      const severities = [...new Set(entries.map((entry) => entry.severity))];
      return [
        card.id,
        {
          textNl: [
            `Gevonden in de ronde van ${date(entries.map((entry) => entry.foundAt).sort()[0]!)}, en nu nog aanwezig.`,
            ...(sameScale && !severities.includes(card.severity) ? [`De ernst was toen ${severities.join(" en ")}.`] : []),
            ...(again < total ? [`Van de ${total} bevindingen van toen ${again === 1 ? "is" : "zijn"} er ${again} opnieuw gevonden.`] : []),
            ...new Set(entries.map(decidedNl).filter(Boolean)),
          ].join(" "),
          returned: entries.some(solvedThen),
        },
      ];
    }),
  );
  const gone = history.defects.filter((entry) => entry.foundAgain.length === 0);
  const fresh = cards.filter((card) => !known.has(card.id)).length;
  const counted = (count: number, merged: boolean): string => (merged ? plural(count, "gebrek", "gebreken") : plural(count, "bevinding", "bevindingen"));
  const stayed = history.defects.length - gone.length;
  return {
    rows: [...history.rounds, roundOf(evaluation, history.reasonsNl)].map((round) => ({ dateNl: date(round.evaluatedAt), madeWithNl: round.madeWithNl, pagesNl: `${round.sample.pages} van ${round.sample.populationSize}`, ...round.tally, defects: round.defects })),
    cautionsNl: [...history.rounds.map((round) => [round.evaluatedAt, round.reasonsNl] as const), [evaluation.evaluatedAt, history.reasonsNl] as const].flatMap(([at, reasons]) => reasons.map((reason) => `${date(at)}: ${reason}`)),
    countsNl: `De ronde van ${then} vond ${counted(history.defects.length, last.defects !== null)}. Daarvan ${stayed === 1 ? "is" : "zijn"} er ${stayed} opnieuw gevonden en ${gone.length} niet meer. ${fresh === 0 ? "Er is niets nieuws bij gekomen" : `Nieuw in deze ronde: ${counted(fresh, evaluation.defects !== undefined)}`}.`,
    ofCard,
    returned: cards.filter((card) => ofCard[card.id]!.returned).map((card) => ({ cardId: card.id, titleNl: card.titleNl, textNl: `Na de ronde van ${then} besloten als opgelost, en nu opnieuw gevonden.` })),
    gone: gone.map((entry) => ({ titleNl: entry.titleNl, criterion: entry.criterion, textNl: [entry.goneNl ? `${entry.goneNl.replace(/^./, (letter) => letter.toUpperCase())}.` : "", decidedNl(entry)].filter(Boolean).join(" ") })),
  };
}
