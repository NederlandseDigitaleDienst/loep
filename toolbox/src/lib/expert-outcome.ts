import type { FindingsSummary, MadeWith, OwnClass } from "../commands/compare-findings.ts";
import { ANSWER_CLASSES, type AnswerClass, type ExpertAnswers, type ExpertKey, type Origin } from "./expert-package.ts";
import { compareCriterionIds } from "./wcag.ts";

/*
 * What a comparison of loep with audits by experts says (validatie/deskundigen/protocol.md): the
 * cross table, the wrong "voldoet", the found share, the precision as blind experts judged it, and
 * how alike two runs on one site are. Every measure is a share over sites with an interval that
 * takes into account that criteria and findings of one site resemble each other. No language model,
 * and nothing here names a site: a label is all that comes out.
 */

/** One site of the comparison, with what was read for it. */
export interface StudySite {
  label: string;
  summary: FindingsSummary;
  /** A second, complete run on the same site against the same reference. */
  again?: FindingsSummary;
  judged?: { key: ExpertKey; answers: ExpertAnswers[] };
}

export interface Threshold {
  measure: MeasureId;
  /** The bound of the interval that has to lie on the right side of `value`. */
  bound: "low" | "high";
  value: number;
  minSites: number;
  minUnits: number;
}

export interface Thresholds {
  schema: "loep/expert-thresholds/1";
  /** "voorstel" until a person decided on them; then no result counts for 1.0.0. */
  status: "voorstel" | "vastgesteld";
  /** Date of the decision, or null. */
  decidedOn: string | null;
  thresholds: Threshold[];
}

export const MEASURES = {
  falsePass: 'Onterecht "voldoet": criteria die de deskundige afkeurt en die loep goedkeurt of niet van toepassing noemt',
  passWrong: 'Van wat loep "voldoet" of "niet van toepassing" noemt: door de deskundige afgekeurd',
  undecided: "Criteria die de deskundige afkeurt en die loep openlaat",
  found: "Bevindingen van de deskundige die loep vindt",
  unjustified: "Bevindingen van loep die onterecht zijn, blind beoordeeld",
  justified: "Bevindingen van loep die terecht zijn, blind beoordeeld",
  missedReal: "Bevindingen van de deskundige die loep mist en die blind beoordeeld terecht zijn",
  sameOutcome: "Criteria met dezelfde uitkomst (afgekeurd of niet) in twee runs",
  foundTwice: "Bevindingen van de deskundige die loep in beide runs vindt, van die het in minstens één run vindt",
} as const;
export type MeasureId = keyof typeof MEASURES;

/** What a measure counts. */
const UNIT_NL: Record<MeasureId, string> = { falsePass: "criteria", passWrong: "criteria", undecided: "criteria", found: "bevindingen", unjustified: "bevindingen", justified: "bevindingen", missedReal: "bevindingen", sameOutcome: "criteria", foundTwice: "bevindingen" };

/** One site in a share: `hits` of `units`, and how many units of the site each of these stands for. */
export interface Part {
  label: string;
  hits: number;
  units: number;
  weight: number;
}

export interface Share {
  parts: Part[];
  hits: number;
  units: number;
  /** Sites with at least one unit. */
  sites: number;
  /** Null without units. */
  value: number | null;
  low: number | null;
  high: number | null;
  /** The number of independent units the interval counts with: never more than `units`. */
  effective: number;
}

const Z = 1.959964;
/** The 97.5% point of the t-distribution with 1, 2, 3 ... degrees of freedom. */
const T = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093];
const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);

/** The 95% interval of Wilson for a share `p` of `n` units. Unlike the textbook interval it has a width at 0 and at 1 too. */
export function wilson(p: number, n: number): { low: number; high: number } {
  const z2 = Z * Z;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (Z / (1 + z2 / n)) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return { low: p === 0 ? 0 : Math.max(0, centre - half), high: p === 1 ? 1 : Math.min(1, centre + half) };
}

/**
 * A share over sites. Units of one site resemble each other, so 100 criteria of 5 sites say less than
 * 100 criteria of 100 sites. The interval therefore counts with an effective number of units: the
 * variance between the sites (the ratio estimator for clusters) decides how many independent units
 * would vary as much. A few sites tell little about that variance, so what is above chance counts
 * heavier with fewer sites (the t-distribution instead of the normal one). Sites that vary less than
 * chance never make the interval narrower. With one site, or a share of 0 or 1, the variance between
 * sites is unknown and the units count as independent.
 */
export function shareOver(all: Part[]): Share {
  const parts = all.filter((part) => part.units > 0);
  const hits = sum(parts.map((part) => part.hits));
  const units = sum(parts.map((part) => part.units));
  if (units === 0) return { parts, hits, units, sites: 0, value: null, low: null, high: null, effective: 0 };
  const total = sum(parts.map((part) => part.weight * part.units));
  const value = sum(parts.map((part) => part.weight * part.hits)) / total;
  let effective = total ** 2 / sum(parts.map((part) => part.weight ** 2 * part.units));
  const k = parts.length;
  if (k > 1 && value > 0 && value < 1) {
    const variance = ((k / (k - 1)) * sum(parts.map((part) => (part.weight * (part.hits - value * part.units)) ** 2))) / total ** 2;
    const above = variance / ((value * (1 - value)) / effective) - 1;
    if (above > 0) effective /= 1 + above * ((T[k - 2] ?? Z) / Z) ** 2;
  }
  return { parts, hits, units, sites: k, value, ...wilson(value, effective), effective };
}

/** The largest number of hits in `units` whose upper bound still stays at or under `limit`; null when even 0 does not. */
export function largestAllowed(units: number, limit: number): number | null {
  let allowed: number | null = null;
  for (let hits = 0; hits <= units && wilson(hits / units, units).high <= limit; hits++) allowed = hits;
  return allowed;
}

export const LOEP_ROWS = ["failed", "passed", "inapplicable", "open"] as const;
export type LoepRow = (typeof LOEP_ROWS)[number];
export type CrossTable = Record<LoepRow, { failed: number; notFailed: number }>;

const rowOf = (outcome: string): LoepRow => (outcome === "failed" || outcome === "passed" || outcome === "inapplicable" ? outcome : "open");

/** The cross table of one site, over the criteria that count (see `leftOutCriteria`). */
function crossTable(summary: FindingsSummary, leftOut: ReadonlySet<string>): CrossTable {
  const table = Object.fromEntries(LOEP_ROWS.map((row) => [row, { failed: 0, notFailed: 0 }])) as CrossTable;
  const { criteria } = summary;
  table.failed.failed = criteria.bothFailed.filter((id) => !leftOut.has(id)).length;
  for (const { id, ours } of criteria.missed) if (!leftOut.has(id)) table[rowOf(ours)].failed++;
  table.failed.notFailed = criteria.onlyOurs.length;
  for (const [outcome, count] of Object.entries(criteria.neitherFailed)) table[rowOf(outcome)].notFailed += count;
  return table;
}

/**
 * Criteria the expert failed only on defects that say nothing about what loep saw: both
 * classifications call every one of them gone (repaired between the two audits) or out of reach
 * (such as a document on another domain). They count nowhere, whatever loep concluded.
 */
export function leftOutCriteria(summary: FindingsSummary): Set<string> {
  const failed = [...summary.criteria.bothFailed, ...summary.criteria.missed.map((entry) => entry.id)];
  return new Set(failed.filter((id) => {
    const findings = summary.findings.filter((finding) => finding.criterion === id);
    return findings.length > 0 && findings.every((finding) => finding.agreed === "niet-meer-aanwezig" || finding.agreed === "buiten-bereik");
  }));
}

export interface JudgedItem {
  origin: Origin;
  /** One answer for all judges who could check the finding, the least favourable to loep; null when nobody could. */
  class: OwnClass | null;
}

/**
 * From light to heavy. Where judges differ, the answer counts that is least favourable to loep: the
 * heaviest for a finding of loep, the lightest for one of the expert that loep missed.
 */
const STRICTNESS: OwnClass[] = ["terecht", "discutabel", "onterecht"];

export function judgedItems(key: ExpertKey, answers: ExpertAnswers[]): JudgedItem[] {
  return key.items.map((item) => {
    const classes = answers.map((judge) => judge.items.find((entry) => entry.nr === item.nr)!.class).filter((value): value is OwnClass => value !== "niet-na-te-gaan");
    return { origin: item.origin, class: classes.length === 0 ? null : [...classes].sort((one, two) => STRICTNESS.indexOf(one) - STRICTNESS.indexOf(two)).at(item.origin === "loep" ? -1 : 0)! };
  });
}

const failedByLoep = (summary: FindingsSummary): Set<string> => new Set([...summary.criteria.bothFailed, ...summary.criteria.onlyOurs]);

export interface CriterionRow {
  criterion: string;
  bothFailed: number;
  falsePass: number;
  undecided: number;
  onlyLoep: number;
}

export interface ExpertOutcome {
  schema: "loep/expert-outcome/1";
  noteNl: string;
  /** The code and the model that made every run; null when that was not kept, which only an answer key may have. */
  madeWith: MadeWith | null;
  sites: {
    label: string;
    referenceKind: FindingsSummary["referenceKind"];
    table: CrossTable;
    /** Criteria that count nowhere: every defect the expert named was gone or out of reach. */
    leftOut: string[];
    /** Criteria with a finding of the expert that the table does not have as failed, such as those failed on documents only. */
    outsideTable: string[];
    /** Criteria that turned between the two runs, or null without a second run. */
    turned: string[] | null;
    judges: number;
  }[];
  table: CrossTable;
  criteria: CriterionRow[];
  measures: Record<MeasureId, Share>;
  /** Per origin how the judged findings fell, and how many nobody could check. */
  classes: Record<Origin, Record<OwnClass | "niet-na-te-gaan", number>>;
  /** Findings two judges both answered, and at how many they gave the same answer. */
  judges: { compared: number; same: number };
  /** Whether the judges could tell where a finding came from: right and wrong guesses, and how often they had no idea. */
  blinding: { right: number; wrong: number; noIdea: number; /** Of the guesses, how many were about a finding of loep: always naming the larger group scores that share. */ aboutLoep: number };
  thresholds: { status: Thresholds["status"]; decidedOn: string | null; rows: (Threshold & { result: ThresholdResult })[] };
}
export type ThresholdResult = "gehaald" | "niet gehaald" | "te weinig gegevens" | "niet gemeten";

const BLIND: readonly MeasureId[] = ["unjustified", "justified", "missedReal"];

/** A measure of the blind judgement needs two judges on every site it was done for. */
function against(threshold: Threshold, share: Share, oneJudge: boolean): ThresholdResult {
  if (share.value === null) return "niet gemeten";
  if (oneJudge && BLIND.includes(threshold.measure)) return "te weinig gegevens";
  if (share.sites < threshold.minSites || share.units < threshold.minUnits) return "te weinig gegevens";
  return (threshold.bound === "high" ? share.high! <= threshold.value : share.low! >= threshold.value) ? "gehaald" : "niet gehaald";
}

/** Refuse what cannot be put together: a label twice, a run that is not complete, a key of another comparison, runs of different code. */
function checkSites(sites: StudySite[], decided: boolean): MadeWith | null {
  if (sites.length === 0) throw new Error("de vergelijking heeft geen sites");
  const labels = sites.map((site) => site.label);
  const twice = labels.find((label, index) => labels.indexOf(label) !== index);
  if (twice) throw new Error(`label ${twice} staat er twee keer in`);
  for (const { label, summary, again, judged } of sites) {
    for (const run of again ? [summary, again] : [summary]) {
      const untested = run.criteria.missed.some((entry) => entry.ours === "untested") || (run.criteria.neitherFailed.untested ?? 0) > 0;
      if (run.reference.leftOut > 0 || untested) throw new Error(`${label}: een run beoordeelde niet alle criteria; vergelijk alleen volledige runs`);
      if (run.referenceKind === "audit" && !run.provenance.madeWith) throw new Error(`${label}: met welke versie van loep een run is gemaakt, staat er niet in; draai compare --findings merge opnieuw`);
    }
    if (again) {
      const ids = (of: FindingsSummary): string => of.findings.map((finding) => finding.id).sort().join("\n");
      if (again.site !== summary.site || ids(again) !== ids(summary) || again.criteria.criteria !== summary.criteria.criteria) throw new Error(`${label}: de tweede run is niet van dezelfde site tegen hetzelfde onderzoek`);
      if (again.provenance.evaluationSha256 === summary.provenance.evaluationSha256) throw new Error(`${label}: de tweede run is dezelfde run als de eerste`);
    }
    if (judged && judged.key.evaluationSha256 !== summary.provenance.evaluationSha256) throw new Error(`${label}: de sleutel hoort bij een andere run dan deze vergelijking`);
    if (judged && new Set(judged.answers.map((answer) => answer.judge)).size !== judged.answers.length) throw new Error(`${label}: twee formulieren van dezelfde beoordelaar`);
  }
  const made = sites.flatMap(({ summary, again }) => [summary, again].flatMap((run) => (run?.provenance.madeWith ? [run.provenance.madeWith] : [])));
  const versions = [...new Set(made.map(madeWithNl))];
  if (versions.length > 1) throw new Error(`de runs zijn niet met dezelfde code en hetzelfde model gemaakt: ${versions.join("; ")}`);
  if (decided && made[0]?.dirty) throw new Error("de runs zijn gemaakt met wijzigingen die niet zijn vastgelegd; een meting tegen vastgestelde drempels draait op een tag");
  return made[0] ?? null;
}

const madeWithNl = (of: MadeWith): string => `loep ${of.version}, commit ${of.commit ?? "onbekend"}${of.dirty ? " met wijzigingen die niet zijn vastgelegd" : ""}, model ${of.model}`;

export function expertOutcome(sites: StudySite[], thresholds: Thresholds, noteNl: string): ExpertOutcome {
  const madeWith = checkSites(sites, thresholds.status === "vastgesteld");
  const parts = Object.fromEntries(Object.keys(MEASURES).map((id) => [id, [] as Part[]])) as Record<MeasureId, Part[]>;
  const add = (measure: MeasureId, label: string, hits: number, units: number, weight = 1): void => void parts[measure].push({ label, hits, units, weight });
  const perCriterion = new Map<string, CriterionRow>();
  const row = (criterion: string): CriterionRow => {
    if (!perCriterion.has(criterion)) perCriterion.set(criterion, { criterion, bothFailed: 0, falsePass: 0, undecided: 0, onlyLoep: 0 });
    return perCriterion.get(criterion)!;
  };
  const emptyClasses = (): ExpertOutcome["classes"][Origin] => ({ terecht: 0, discutabel: 0, onterecht: 0, "niet-na-te-gaan": 0 });
  const classes: ExpertOutcome["classes"] = { loep: emptyClasses(), deskundige: emptyClasses() };
  const judges = { compared: 0, same: 0 };
  const blinding = { right: 0, wrong: 0, noIdea: 0, aboutLoep: 0 };
  const rows: ExpertOutcome["sites"] = [];

  for (const { label, summary, again, judged } of sites) {
    const leftOut = leftOutCriteria(summary);
    const table = crossTable(summary, leftOut);
    const failedByExpert = sum(LOEP_ROWS.map((name) => table[name].failed));
    const wrongPass = table.passed.failed + table.inapplicable.failed;
    add("falsePass", label, wrongPass, failedByExpert);
    add("undecided", label, table.open.failed, failedByExpert);
    add("passWrong", label, wrongPass, wrongPass + table.passed.notFailed + table.inapplicable.notFailed);
    add("found", label, summary.reference.classes.gevonden.agreed, summary.reference.stillPresent.agreed);

    for (const id of summary.criteria.bothFailed) if (!leftOut.has(id)) row(id).bothFailed++;
    for (const { id, ours } of summary.criteria.missed) if (!leftOut.has(id)) row(id)[rowOf(ours) === "open" ? "undecided" : "falsePass"]++;
    for (const id of summary.criteria.onlyOurs) row(id).onlyLoep++;

    let turned: string[] | null = null;
    if (again) {
      const [first, second] = [failedByLoep(summary), failedByLoep(again)];
      turned = [...first].filter((id) => !second.has(id)).concat([...second].filter((id) => !first.has(id))).sort(compareCriterionIds);
      add("sameOutcome", label, summary.criteria.criteria - turned.length, summary.criteria.criteria);
      const foundIn = (of: FindingsSummary): Set<string> => new Set(of.findings.filter((finding) => finding.agreed === "gevonden").map((finding) => finding.id));
      const [one, two] = [foundIn(summary), foundIn(again)];
      add("foundTwice", label, [...one].filter((id) => two.has(id)).length, new Set([...one, ...two]).size);
    }

    if (judged && judged.answers.length > 0) {
      const { key, answers } = judged;
      const items = judgedItems(key, answers);
      for (const item of items) classes[item.origin][item.class ?? "niet-na-te-gaan"]++;
      const count = (origin: Origin, name?: OwnClass): number => items.filter((item) => item.origin === origin && item.class !== null && (name === undefined || item.class === name)).length;
      // A sample of the findings stands for all of them: each judged finding weighs as many as it stands for.
      const weight = (origin: Origin): number => (key.chosen[origin] === 0 ? 1 : key.population[origin] / key.chosen[origin]);
      add("unjustified", label, count("loep", "onterecht"), count("loep"), weight("loep"));
      add("justified", label, count("loep", "terecht"), count("loep"), weight("loep"));
      add("missedReal", label, count("deskundige", "terecht"), count("deskundige"), weight("deskundige"));
      for (const { nr, origin } of key.items) {
        const given = answers.map((judge) => judge.items.find((entry) => entry.nr === nr)!.class);
        if (given.length === 2) {
          judges.compared++;
          if (given[0] === given[1]) judges.same++;
        }
        for (const judge of answers) {
          const guess = judge.guesses.find((entry) => entry.nr === nr)?.origin ?? "geen-idee";
          if (guess === "geen-idee") {
            blinding.noIdea++;
            continue;
          }
          if (origin === "loep") blinding.aboutLoep++;
          if ((guess === "programma") === (origin === "loep")) blinding.right++;
          else blinding.wrong++;
        }
      }
    }

    const inTable = new Set([...summary.criteria.bothFailed, ...summary.criteria.missed.map((entry) => entry.id)]);
    const outsideTable = [...new Set(summary.findings.map((finding) => finding.criterion))].filter((id) => !inTable.has(id)).sort(compareCriterionIds);
    rows.push({ label, referenceKind: summary.referenceKind, table, leftOut: [...leftOut].sort(compareCriterionIds), outsideTable, turned, judges: judged?.answers.length ?? 0 });
  }

  const table = Object.fromEntries(LOEP_ROWS.map((name) => [name, { failed: sum(rows.map((site) => site.table[name].failed)), notFailed: sum(rows.map((site) => site.table[name].notFailed)) }])) as CrossTable;
  const measures = Object.fromEntries(Object.entries(parts).map(([id, list]) => [id, shareOver(list)])) as Record<MeasureId, Share>;
  return {
    schema: "loep/expert-outcome/1",
    noteNl,
    madeWith,
    sites: rows,
    table,
    criteria: [...perCriterion.values()].sort((left, right) => compareCriterionIds(left.criterion, right.criterion)),
    measures,
    classes,
    judges,
    blinding,
    thresholds: { status: thresholds.status, decidedOn: thresholds.decidedOn, rows: thresholds.thresholds.map((threshold) => ({ ...threshold, result: against(threshold, measures[threshold.measure], rows.some((site) => site.judges === 1)) })) },
  };
}

const percent = (value: number | null): string => (value === null ? "n.v.t." : `${(Math.round(value * 1000) / 10).toLocaleString("nl-NL")}%`);
const interval = (share: Share): string => (share.value === null ? "niet gemeten" : `${percent(share.low)} tot ${percent(share.high)}`);
const ROW_NL: Record<LoepRow, string> = { failed: "Voldoet niet", passed: "Voldoet", inapplicable: "Niet van toepassing", open: "Open" };
const CLASS_NL: Record<AnswerClass, string> = { terecht: "Terecht", discutabel: "Discutabel", onterecht: "Onterecht", "niet-na-te-gaan": "Niet na te gaan" };

/** What the thresholds say together, in one paragraph that cannot be read as more than it is. */
export function conclusionNl(outcome: ExpertOutcome): string {
  if (outcome.sites.some((site) => site.referenceKind === "answer-key")) return "Minstens één referentie is een antwoordsleutel en geen onderzoek van een deskundige. Deze uitkomst toetst het rekenwerk en zegt niets over de drempels voor 1.0.0.";
  const { rows, status, decidedOn } = outcome.thresholds;
  const open = rows.filter((row) => row.result === "te weinig gegevens" || row.result === "niet gemeten").length;
  const failed = rows.filter((row) => row.result === "niet gehaald").length;
  const reached = failed > 0 ? `${failed} van de ${rows.length} drempels niet gehaald` : open > 0 ? `over ${open} van de ${rows.length} drempels valt nog niets te zeggen` : `alle ${rows.length} drempels gehaald`;
  return status === "vastgesteld" ? `Uitkomst tegen de drempels, vastgesteld op ${decidedOn}: ${reached}.` : `De drempels zijn een voorstel en nog niet vastgesteld. Tegen het voorstel: ${reached}. Voor 1.0.0 telt dit niet mee.`;
}

export function expertMarkdown(outcome: ExpertOutcome): string {
  const { measures, sites, classes, judges, blinding } = outcome;
  const crossRows = (table: CrossTable): string[] => LOEP_ROWS.map((name) => `| ${ROW_NL[name]} | ${table[name].failed} | ${table[name].notFailed} |`);
  const siteOf = (id: MeasureId, label: string): string => {
    const part = measures[id].parts.find((entry) => entry.label === label);
    return part ? `${part.hits} van ${part.units}` : "";
  };
  const guesses = blinding.right + blinding.wrong;
  const remarks = sites.flatMap((site) => [
    ...(site.leftOut.length > 0 ? [`- ${site.label}: niet meegeteld ${site.leftOut.join(", ")}. Alle gebreken die de deskundige eronder noemt, waren er bij de run van loep niet meer of liggen buiten bereik van loep.`] : []),
    ...(site.outsideTable.length > 0 ? [`- ${site.label}: de deskundige heeft bevindingen onder ${site.outsideTable.join(", ")}, maar in de kruistabel staat dat niet als afgekeurd: het is alleen op documenten afgekeurd, of het hoort niet bij de versie van WCAG van het onderzoek. Deze bevindingen tellen wel mee bij gevonden en gemist.`] : []),
    ...(site.judges === 1 ? [`- ${site.label}: de bevindingen zijn door één deskundige beoordeeld in plaats van door twee.`] : []),
    ...(site.judges === 0 ? [`- ${site.label}: de bevindingen zijn niet blind beoordeeld.`] : []),
  ]);
  const lines = [
    "# Loep naast onderzoeken van deskundigen",
    "",
    outcome.noteNl,
    "",
    outcome.madeWith ? `Gemaakt met ${madeWithNl(outcome.madeWith)}.` : "Met welke versie van loep de runs zijn gemaakt, is hier niet vastgelegd.",
    "",
    "## Drempels",
    "",
    conclusionNl(outcome),
    "",
    "| Maat | Gemeten | 95%-interval | Drempel | Uitkomst |",
    "|---|---|---|---|---|",
    ...outcome.thresholds.rows.map((row) => {
      const share = measures[row.measure];
      return `| ${MEASURES[row.measure]} | ${percent(share.value)} | ${interval(share)} | ${row.bound === "high" ? "bovengrens hooguit" : "ondergrens minstens"} ${percent(row.value)}, bij minstens ${row.minSites} sites en ${row.minUnits} ${UNIT_NL[row.measure]} | ${row.result} |`;
    }),
    "",
    "## Alle maten",
    "",
    "| Maat | Aantal | Sites | Aandeel | 95%-interval | Telt als |",
    "|---|---|---|---|---|---|",
    ...(Object.keys(MEASURES) as MeasureId[]).map((id) => {
      const share = measures[id];
      return `| ${MEASURES[id]} | ${share.units === 0 ? "" : `${share.hits} van ${share.units}`} | ${share.sites} | ${percent(share.value)} | ${interval(share)} | ${share.units === 0 ? "" : Math.round(share.effective)} |`;
    }),
    "",
    '"Telt als" is het aantal onafhankelijke criteria of bevindingen waarmee het interval rekent. Het is lager dan het aantal als sites onderling verschillen of als van een site een steekproef is beoordeeld. Met één site zegt een interval niets over andere sites.',
    "",
    "## Kruistabel per criterium",
    "",
    "| Loep | Deskundige: afgekeurd | Deskundige: niet afgekeurd |",
    "|---|---|---|",
    ...crossRows(outcome.table),
    "",
    'Een criterium dat alleen loep afkeurt, is geen bewezen fout: een onderzoek noemt voorbeelden en is niet uitputtend. Of zo\'n afkeuring klopt, zegt de blinde beoordeling hieronder.',
    ...(remarks.length > 0 ? ["", ...remarks] : []),
    "",
    "Per criterium, in aantallen sites. Een criterium dat geen van beide ergens afkeurde, staat er niet in.",
    "",
    '| Criterium | Beide afgekeurd | Loep onterecht "voldoet" | Loep open | Alleen loep |',
    "|---|---|---|---|---|",
    ...outcome.criteria.map((row) => `| ${row.criterion} | ${row.bothFailed} | ${row.falsePass} | ${row.undecided} | ${row.onlyLoep} |`),
    "",
    "## Per site",
    "",
    '| Site | Onterecht "voldoet" | Open | Gevonden | Loep onterecht | Loep terecht | Zelfde uitkomst in twee runs |',
    "|---|---|---|---|---|---|---|",
    ...sites.map((site) => `| ${site.label} | ${(["falsePass", "undecided", "found", "unjustified", "justified", "sameOutcome"] as const).map((id) => siteOf(id, site.label)).join(" | ")} |`),
    ...sites.filter((site) => site.turned && site.turned.length > 0).map((site, index) => `${index === 0 ? "\n" : ""}- ${site.label}, omgeslagen tussen de twee runs: ${site.turned!.join(", ")}.`),
    "",
    "## Blinde beoordeling",
    "",
    ...(judges.compared + blinding.right + blinding.wrong + blinding.noIdea === 0
      ? ["Er is geen blinde beoordeling."]
      : [
          "| Oordeel | Bevindingen van loep | Bevindingen van de deskundige die loep miste |",
          "|---|---|---|",
          ...ANSWER_CLASSES.map((name) => `| ${CLASS_NL[name]} | ${classes.loep[name]} | ${classes.deskundige[name]} |`),
          "",
          `Geven twee beoordelaars een verschillend oordeel, dan telt het oordeel dat het minst gunstig is voor loep: bij een bevinding van loep het strengste, bij een gemiste bevinding het mildste. ${judges.compared === 0 ? "Geen enkele bevinding is door twee deskundigen beoordeeld." : `Bij ${judges.same} van de ${judges.compared} bevindingen gaven ze hetzelfde antwoord (${percent(judges.same / judges.compared)}).`}`,
          "",
          guesses === 0
            ? "Geen beoordelaar deed een gok naar de herkomst van een bevinding."
            : `Blind of niet: de beoordelaars raadden de herkomst ${blinding.right} van de ${guesses} keer goed (${percent(blinding.right / guesses)}) en hadden ${blinding.noIdea} keer geen idee. Wie steeds de grootste groep noemt, scoort ${percent(Math.max(blinding.aboutLoep, guesses - blinding.aboutLoep) / guesses)}. Ligt het aandeel goed daar duidelijk boven, dan was de herkomst te zien en is de precisie met die kanttekening te lezen.`,
        ]),
    "",
  ];
  return lines.join("\n");
}
