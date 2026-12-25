import { madeWith, type CriterionOutcome, type Evaluation } from "./evaluation.ts";
import { siteOrigins } from "./origins.ts";

/**
 * The rounds of one site next to each other, from their publications alone: what the index of the
 * site shows, and the bar around each report (`rounds-html.ts`). Rounds are compared per criterion. A finding has no
 * identity across evaluations that were made apart from each other; a criterion has.
 */

/** The verdict on one criterion, as the comparison of rounds needs it. */
export interface PublishedCriterion {
  id: string;
  titleNl: string;
  level: string;
  versions: string[];
  outcome: CriterionOutcome;
}

/** What a publication says about one round, next to its report: what the index of the site is made from. */
export interface PublicationBase {
  site: string;
  baseUrl: string;
  evaluatedAt: string;
  evaluationSha256: string;
  sealSha256: string | null;
  signed: boolean;
  signedAt: string | null;
  /** The function and organisation of the signer, as the report prints them. Never the name. */
  signedBy: string | null;
  status: { "2.1": string; "2.2": string };
  files: string[];
}

/** A round from before a publication said what was judged: it is in the index, and cannot be compared. */
export interface PublicationV1 extends PublicationBase {
  schema: "loep/publication/1";
}

export interface Publication extends PublicationBase {
  schema: "loep/publication/2";
  /** The version of loep that measured and judged, without its commit. */
  madeWithNl: string;
  /** What belonged to the evaluation: its origins, and in words what was left out. */
  scope: { origins: string[]; excludedNl: string[] };
  /** The addresses of the pages that were examined, out of how many. */
  sample: { populationSize: number; pages: string[] };
  /** Things to repair; null for an evaluation from before findings were merged into defects. */
  defects: number | null;
  criteria: PublishedCriterion[];
  /** The evaluation this one follows up, by its hash; null when it stands on its own. */
  followsUpSha256: string | null;
}

export interface Round {
  dir: string;
  publication: Publication | PublicationV1;
}

/** How a round was done, as far as it decides whether another round measured the same thing. */
export type MethodOf = Pick<Publication, "madeWithNl" | "scope" | "sample">;

/** The part of a publication that makes rounds comparable, from the evaluation. */
export function comparable(evaluation: Evaluation): Pick<Publication, "madeWithNl" | "scope" | "sample" | "defects" | "criteria" | "followsUpSha256"> {
  return {
    madeWithNl: madeWith(evaluation),
    scope: { origins: siteOrigins(evaluation.site), excludedNl: evaluation.scope.excludedNl },
    sample: { populationSize: evaluation.sample.populationSize, pages: evaluation.sample.items.map((item) => item.url) },
    defects: evaluation.defects?.length ?? null,
    criteria: evaluation.criteria.map(({ id, titleNl, level, versions, outcome }) => ({ id, titleNl, level, versions, outcome })),
    followsUpSha256: evaluation.followsUp?.sha256 ?? null,
  };
}

export const compares = (publication: Round["publication"]): publication is Publication => publication.schema === "loep/publication/2";

/** What happened to a criterion between two rounds, in the order the index shows it. */
const CHANGES = ["fresh", "remained", "solved", "judged", "reopened", "stillOpen"] as const;
export type Change = (typeof CHANGES)[number];

export const isOpen = (outcome: CriterionOutcome): boolean => outcome === "cantTell" || outcome === "untested";

/** An outcome that was open says nothing about the site then: a failure after it is not called new, and an open outcome after a failure is not called solved. */
function changeOf(before: CriterionOutcome, after: CriterionOutcome): Change | null {
  if (isOpen(before)) return isOpen(after) ? "stillOpen" : "judged";
  if (isOpen(after)) return "reopened";
  if (before === "failed") return after === "failed" ? "remained" : "solved";
  return after === "failed" ? "fresh" : null;
}

export interface RoundComparison {
  current: Round & { publication: Publication };
  previous: Round & { publication: Publication };
  changes: { change: Change; criteria: (PublishedCriterion & { before: CriterionOutcome })[] }[];
  /** How many criteria passed, or did not apply, both times. */
  unchanged: number;
  /** Why a difference between the two can come from the evaluation and not from the site; empty when both were done the same way. */
  reasonsNl: string[];
}

export const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
const pageKey = (url: string): string => url.replace(/#.*$/, "").replace(/\/+$/, "");

/** Why two rounds do not measure the same thing: the version of loep, the scope and the sample. */
export function methodReasonsNl(current: MethodOf, previous: MethodOf): string[] {
  const reasons: string[] = [];
  if (current.madeWithNl !== previous.madeWithNl) reasons.push(`Een andere versie van loep: toen ${previous.madeWithNl}, nu ${current.madeWithNl}. Een nieuwe versie kan meer of minder vinden op dezelfde site.`);
  const [originsNow, originsThen] = [current.scope.origins, previous.scope.origins].map((origins) => [...origins].sort().join(", "));
  if (originsNow !== originsThen) reasons.push(`Een andere afbakening: toen ${originsThen}, nu ${originsNow}.`);
  else if ([...current.scope.excludedNl].sort().join("\n") !== [...previous.scope.excludedNl].sort().join("\n")) reasons.push("Een andere afbakening: wat buiten het onderzoek viel, is niet hetzelfde. De rapporten noemen het bij de scope.");
  const then = new Set(previous.sample.pages.map(pageKey));
  const shared = current.sample.pages.filter((url) => then.has(pageKey(url))).length;
  if (shared !== current.sample.pages.length || shared !== then.size) reasons.push(`Een andere steekproef: toen ${plural(previous.sample.pages.length, "pagina", "pagina's")}, nu ${current.sample.pages.length}, waarvan ${shared} beide keren ${shared === 1 ? "is" : "zijn"} onderzocht.`);
  return reasons;
}

/**
 * The round before `current`: the one it follows up when that is here, else the last one before it.
 * `rounds` stands newest first. Null for the first round, and when either cannot be compared.
 */
export function compareWithPrevious(current: Round, rounds: Round[]): RoundComparison | null {
  const { publication } = current;
  if (!compares(publication)) return null;
  const earlier = rounds.slice(rounds.findIndex((round) => round.dir === current.dir) + 1);
  const previous = earlier.find((round) => round.publication.evaluationSha256 === publication.followsUpSha256) ?? earlier[0];
  if (!previous || !compares(previous.publication)) return null;
  const then = new Map(previous.publication.criteria.map((criterion) => [criterion.id, criterion.outcome]));
  const rows = publication.criteria.map((criterion) => {
    const before = then.get(criterion.id) ?? "untested";
    return { ...criterion, before, change: changeOf(before, criterion.outcome) };
  });
  return {
    current: { dir: current.dir, publication },
    previous: { dir: previous.dir, publication: previous.publication },
    changes: CHANGES.map((change) => ({ change, criteria: rows.filter((row) => row.change === change) })).filter((group) => group.criteria.length > 0),
    unchanged: rows.filter((row) => row.change === null).length,
    reasonsNl: methodReasonsNl(publication, previous.publication),
  };
}
