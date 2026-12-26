import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ANSWERS_DIR } from "./answer.ts";
import { loadRechecks } from "./recheck.ts";
import { readEvaluation, signatureIsCurrent } from "./sign.ts";
import { decisionLabelNl, loadDecisions, measureDate, remeasuredNl, type Decision, type FindingRecheck } from "../lib/decisions.ts";
import type { Defect } from "../lib/defects.ts";
import { evaluationHash, type CriterionResult, type Evaluation, type ReportFinding } from "../lib/evaluation.ts";
import { groupLabelNl } from "../lib/groups.ts";
import { dateNl, deriveReport, pageLabels, sortDefects, type OpenGroup } from "../lib/report-markdown.ts";
import { CONSEQUENCE_CLAUSE_NL, CONSEQUENCE_NL, TASK_ALL } from "../lib/weighing.ts";
import { compareCriterionIds } from "../lib/wcag.ts";

/**
 * The work list of an evaluation in a form another tool reads: a CSV file for a spreadsheet,
 * or one Markdown block per line for an issue tracker. It holds what the team still has to do and
 * nothing else (#339): first the defects to repair, the heaviest first, then what somebody has to
 * check. A defect is one line: findings about the same place with the same cause, under every
 * criterion they break. What the organisation decided after signing counts: a defect that was
 * measured again as gone, or that will not be repaired, is no work any more. Nothing is sent: the
 * blocks are written for `gh issue create`, and whoever runs that decides what goes out.
 */

/** For a defect that was weighed and hinders no group: it stays a defect. */
const NO_GROUP_NL = "Uit de bevindingen blijkt geen gevolg voor een groep bezoekers. Het blijft een afwijking van de norm.";

const upperFirst = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

export const EXPORT_FORMATS = ["csv", "issues"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Repair a defect, or check something no instrument could settle. */
export type WorkKind = "herstellen" | "nagaan";

/** One line of the work list, with what whoever picks it up needs. */
export interface WorkLine {
  kind: WorkKind;
  id: string;
  titleNl: string;
  /** Null for a line without a finding: nobody weighed it. */
  severity: ReportFinding["severity"] | null;
  owner: string | null;
  mainCriterion: string;
  /** The main criterion first, then the others in WCAG order. */
  criteria: string[];
  pages: string[];
  morePages: boolean;
  component: string | null;
  element: string | null;
  /** What is wrong, or the points to check. */
  observedNl: string[];
  /** Who the defect hinders, a sentence per group with the worst that happens to it; without a weighing, what the judge of the main finding wrote. */
  impactNl: string;
  fixNl: string;
  /** How to check it; empty for a repair. */
  checkNl: string[];
  /** What the organisation decided about the defect, with its date; empty without a decision. */
  decisionNl: string;
  findings: ReportFinding[];
  /** The hindered groups with what happens to each, in a few words; empty without a weighing and when no group is hindered. */
  groupsNl: string;
  /** The core task visitors need the part for, "elke kerntaak", or empty. */
  taskNl: string;
}

/** What the run holds next to the evaluation once it is signed. */
export interface AfterSigning {
  decisions: Decision[];
  rechecks: FindingRecheck[];
}

export interface WorkList {
  lines: WorkLine[];
  /** What is not on the list and why, a sentence each. */
  leftOutNl: string[];
}

const closed = (text: string): string => text.trim().replace(/([^.!?])$/, "$1.");
const count = (ids: string[], one: string, many: string): string => `${ids.length} ${ids.length === 1 ? one : many} (${ids.join(", ")})`;

/** A line per defect, heaviest first as in the report. An evaluation from before defects existed gives a line per finding. */
function defectLines(evaluation: Evaluation): WorkLine[] {
  const findings = evaluation.criteria.flatMap((criterion) => criterion.findings);
  const byId = new Map(findings.map((finding) => [finding.id, finding]));
  const defects: Defect[] =
    evaluation.defects ??
    findings.map((finding) => ({ id: finding.id, titleNl: finding.titleNl, mainCriterion: finding.criterion, mainFindingId: finding.id, alsoCriteria: [], findingIds: [finding.id], pages: [...new Set(finding.locations.map((location) => location.page))], morePages: false, component: finding.component, element: null, severity: finding.severity, owner: finding.owner, mergedBy: [], mainReasonNl: null }));
  const labels = pageLabels(evaluation);
  const tasks = evaluation.weighing?.tasks ?? [];
  return sortDefects(defects).map((defect) => {
    const main = byId.get(defect.mainFindingId)!;
    return {
      kind: "herstellen",
      id: defect.id,
      titleNl: defect.titleNl,
      severity: defect.severity,
      owner: defect.owner,
      mainCriterion: defect.mainCriterion,
      criteria: [defect.mainCriterion, ...defect.alsoCriteria.filter((id) => id !== defect.mainCriterion).sort(compareCriterionIds)],
      pages: labels.filter((label) => defect.pages.includes(label)).concat(defect.pages.filter((page) => !labels.includes(page))),
      morePages: defect.morePages,
      component: defect.component,
      element: defect.element,
      observedNl: [main.observedNl],
      impactNl: !defect.weighing
        ? main.impactNl
        : defect.weighing.affected.length > 0
          ? defect.weighing.affected.map((entry) => `${upperFirst(groupLabelNl(entry.group))} ${CONSEQUENCE_CLAUSE_NL[entry.consequence]}. ${closed(entry.textNl)}`).join(" ")
          : NO_GROUP_NL,
      fixNl: main.fixNl,
      checkNl: [],
      decisionNl: "",
      findings: defect.findingIds.map((id) => byId.get(id)!),
      groupsNl: (defect.weighing?.affected ?? []).map((entry) => `${groupLabelNl(entry.group)} (${CONSEQUENCE_NL[entry.consequence]})`).join("; "),
      taskNl: !defect.weighing || defect.weighing.task === null ? "" : defect.weighing.task === TASK_ALL ? "elke kerntaak" : (tasks.find((task) => task.id === defect.weighing!.task)?.nameNl ?? defect.weighing.task),
    };
  });
}

/** A line about a criterion instead of a defect. */
const criterionLine = (kind: WorkKind, criterion: CriterionResult, titleNl: string, observedNl: string[], labels: string[], checkNl: string[] = []): WorkLine => ({
  kind,
  id: `${kind}-${criterion.id}`,
  titleNl,
  severity: null,
  owner: null,
  mainCriterion: criterion.id,
  criteria: [criterion.id],
  pages: labels.filter((label) => observedNl.some((text) => new RegExp(`\\b${label}\\b`).test(text))),
  morePages: false,
  component: null,
  element: null,
  observedNl,
  impactNl: "",
  fixNl: "",
  checkNl,
  decisionNl: "",
  findings: [],
  groupsNl: "",
  taskNl: "",
});

/** What to check, a line per criterion with every point and how to go about each kind. */
function checkLines(evaluation: Evaluation, signed: boolean): WorkLine[] {
  const { owner, toCheck, notSent, unreachable, unsorted } = deriveReport(evaluation).todo.investigate;
  const byPerson = "Doe wat het punt vraagt, op de pagina's die het noemt.";
  const groups: { items: OpenGroup[]; howNl: string; answered: boolean }[] = [
    { items: owner, howNl: `${byPerson} Vraagt het een keuze, leg die dan voor aan wie daarover gaat.`, answered: true },
    { items: toCheck, howNl: "Kijk op die plek na of het criterium daar ook niet voldoet, en neem het dan mee in het herstel.", answered: false },
    { items: notSent?.items ?? [], howNl: "Een instrument meet wat pas na versturen verschijnt zodra dat mag. Bijlage B van het rapport zegt hoe.", answered: false },
    { items: unreachable, howNl: "Ga na waarom dit deel van de site niet laadde. Laadt het weer, dan stelt een nieuwe meting het vast.", answered: false },
    { items: unsorted, howNl: byPerson, answered: true },
  ];
  const ids = [...new Set(groups.flatMap((group) => group.items.map((item) => item.criterion)))].sort(compareCriterionIds);
  const labels = pageLabels(evaluation);
  return ids.map((id) => {
    const criterion = evaluation.criteria.find((entry) => entry.id === id)!;
    const here = groups.flatMap((group) => group.items.filter((item) => item.criterion === id).map((item) => ({ ...group, pointsNl: item.pointsNl })));
    const answerable = criterion.outcome === "cantTell" && here.some((group) => group.answered);
    return criterionLine("nagaan", criterion, `Nagaan bij ${id}: ${criterion.titleNl}`, here.flatMap((group) => group.pointsNl), labels, [
      ...here.map((group) => group.howNl),
      `Uitleg van het criterium, met voorbeelden: ${criterion.understandingUrl}`,
      ...(answerable
        ? [signed ? "Het onderzoek is afgetekend. Wat eruit komt, telt mee in een volgend onderzoek." : `Leg de uitkomst vast met audit answer --run <run> --criterion ${id}, dan telt ze mee in het rapport. De naam van wie het naging komt alleen in ${ANSWERS_DIR}/.`]
        : []),
    ]);
  });
}

/**
 * The work list: what is left to repair, heaviest first, and then what is left to check. Without
 * `after` the run is not signed, and no decision about a defect exists yet.
 */
export function workList(evaluation: Evaluation, after: AfterSigning | null = null): WorkList {
  const labels = pageLabels(evaluation);
  const repair: WorkLine[] = [];
  const claimed: WorkLine[] = [];
  const gone: string[] = [];
  const declined: string[] = [];
  for (const line of defectLines(evaluation)) {
    const decision = after?.decisions.find((entry) => entry.defect.id === line.id);
    if (!decision) {
      repair.push(line);
      continue;
    }
    if (decision.decision === "zienswijze" || decision.decision === "onevenredig") {
      declined.push(line.id);
      continue;
    }
    const findingIds = line.findings.map((finding) => finding.id);
    const latest = findingIds.map((id) => after!.rechecks.filter((entry) => entry.finding === id).sort((a, b) => a.measuredAt.localeCompare(b.measuredAt)).at(-1)?.outcome);
    const date = measureDate(decision);
    const decided = { ...line, decisionNl: `${decisionLabelNl(decision.decision, date && dateNl(date), remeasuredNl(findingIds, after!.rechecks, dateNl))}${decision.whatNl ? `: ${decision.whatNl}` : ""}` };
    if (decision.decision !== "opgelost" || latest.includes("nog aanwezig")) repair.push(decided);
    else if (latest.every((outcome) => outcome === "opgelost")) gone.push(line.id);
    // The organisation says it is repaired and nobody measured it: that is something to check.
    else claimed.push({ ...decided, kind: "nagaan", checkNl: [`Meet na of het gebrek weg is, met audit recheck --run <run> --finding <nummer>, voor ${findingIds.join(", ")}.`] });
  }
  // A criterion a person found failing has no finding of an instrument, and is work all the same.
  const byPerson = deriveReport(evaluation).todo.person.map((item) => {
    const criterion = evaluation.criteria.find((entry) => entry.id === item.criterion)!;
    return criterionLine("herstellen", criterion, `Voldoet niet aan ${criterion.id}, vastgesteld door een persoon: ${criterion.titleNl}`, [item.textNl], labels);
  });
  const checks = checkLines(evaluation, after !== null);
  const remeasure = evaluation.criteria.filter((criterion) => (criterion.outcome === "cantTell" || criterion.outcome === "untested") && !checks.some((line) => line.mainCriterion === criterion.id)).map((criterion) => criterion.id);
  return {
    lines: [...repair, ...byPerson, ...claimed, ...checks],
    leftOutNl: [
      ...(gone.length > 0 ? [`${count(gone, "gebrek", "gebreken")}: opgelost, en dat is nagemeten`] : []),
      ...(declined.length > 0 ? [`${count(declined, "gebrek", "gebreken")}: de organisatie besloot tot een andere zienswijze of onevenredige last`] : []),
      ...(remeasure.length > 0 ? [`${count(remeasure, "criterium", "criteria")}: open door het onderzoek zelf, dat vraagt een nieuwe meting en geen werk van het team`] : []),
    ],
  };
}

const CSV_HEADER = ["gebrek", "titel", "ernst", "eigenaar", "hoofdcriterium", "criteria", "paginas", "onderdeel", "element", "wat_is_er_mis", "wie_heeft_er_last_van", "oplossing", "bevindingen", "groepen", "kerntaak", "soort", "hoe_na_te_gaan", "besluit"];

/** A field as RFC 4180 writes it: in double quotes when it holds a comma, a quote or a line break, with a quote doubled. */
const csvField = (value: string): string => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

/** The work list as CSV: a header and one row per line, separated by commas, in UTF-8. */
export function workListCsv(lines: WorkLine[]): string {
  const rows = lines.map((line) => [
    line.id,
    line.titleNl,
    line.severity ?? "",
    line.owner ?? "",
    line.mainCriterion,
    line.criteria.join(" "),
    `${line.pages.join(" ")}${line.morePages ? " e.a." : ""}`,
    line.component ?? "",
    line.element ?? "",
    line.observedNl.join(" "),
    line.impactNl,
    line.fixNl,
    line.findings.map((finding) => finding.id).join(" "),
    line.groupsNl,
    line.taskNl,
    line.kind,
    line.checkNl.join(" "),
    line.decisionNl,
  ]);
  return `${[CSV_HEADER, ...rows].map((row) => row.map(csvField).join(",")).join("\r\n")}\r\n`;
}

export interface IssueBlock {
  id: string;
  title: string;
  body: string;
}

/** Per line of the work list a title and a body in Markdown, for an issue tracker. */
export function workListIssues(evaluation: Evaluation, lines: WorkLine[]): IssueBlock[] {
  const labels = pageLabels(evaluation);
  const urlOf = new Map(labels.map((label, index) => [label, evaluation.sample.items[index]?.url ?? ""]));
  const hash = evaluationHash(evaluation).slice(0, 12);
  const chapter = (title: string, text: string[]): string[] => (text.length > 0 ? [`## ${title}`, "", ...text, ""] : []);
  const paragraph = (text: string): string[] => (text ? [text] : []);
  const list = (texts: string[]): string[] => (texts.length > 1 ? texts.map((text) => `- ${text}`) : texts);
  return lines.map((line) => {
    const others = line.criteria.slice(1);
    const places = line.findings.flatMap((finding) => finding.locations.map((location) => `- ${location.page}${urlOf.get(location.page) ? ` (${urlOf.get(location.page)})` : ""}: ${location.where}`));
    // A line without a finding has no places; the pages its text names get their address.
    const where = places.length > 0 ? [...new Set(places)] : line.pages.map((page) => `- ${page}${urlOf.get(page) ? ` (${urlOf.get(page)})` : ""}`);
    const body = [
      ...(line.findings.length > 0 ? [`- Gebrek: ${line.id}`] : []),
      `- Soort: ${line.kind}`,
      ...(line.severity ? [`- Ernst: ${line.severity}`] : []),
      ...(line.owner ? [`- Eigenaar: ${line.owner}`] : []),
      `- WCAG-succescriteria: ${line.mainCriterion} (hoofdcriterium)${others.length > 0 ? `, raakt ook ${others.join(", ")}` : ""}`,
      ...(line.pages.length > 0 ? [`- Pagina's: ${line.pages.join(", ")}${line.morePages ? " en meer" : ""}`] : []),
      ...(line.taskNl ? [`- Kerntaak: ${line.taskNl}`] : []),
      ...(line.component ? [`- Onderdeel: ${line.component}`] : []),
      ...(line.element ? [`- Element: \`${line.element.replace(/`/g, "'")}\``] : []),
      ...(line.decisionNl ? [`- Besluit: ${line.decisionNl}`] : []),
      "",
      ...chapter(line.kind === "nagaan" && line.findings.length === 0 ? "Wat na te gaan is" : "Wat is er mis", list(line.observedNl)),
      ...chapter("Hoe na te gaan", list(line.checkNl)),
      ...chapter("Wie heeft er last van", paragraph(line.impactNl)),
      ...chapter("Oplossing", paragraph(line.fixNl)),
      ...chapter("Waar", where),
      ...chapter("Bevindingen", line.findings.map((finding) => `- ${finding.id} onder ${finding.criterion}: ${finding.titleNl}`)),
      `Uit het toegankelijkheidsonderzoek van ${evaluation.site.name}, evaluatie ${hash}. ${line.findings.length > 0 ? "De bevindingen staan met hun onderbouwing in het rapport." : "Het rapport zegt bij het criterium wat al is onderzocht."}`,
      "",
    ].join("\n");
    return { id: line.id, title: line.titleNl, body };
  });
}

/** The blocks after each other, each opened by a comment with the defect and a heading with its title. */
export const issuesMarkdown = (blocks: IssueBlock[]): string => blocks.map((block) => `<!-- ${block.id} -->\n# ${block.title}\n\n${block.body}`).join("\n");

export interface ExportResult {
  format: ExportFormat;
  /** How many lines are repairs, and how many are something to check. */
  repairs: number;
  checks: number;
  /** What is not on the list and why. */
  leftOutNl: string[];
  /** The files written; empty when the export went to standard output. */
  written: string[];
  /** The text, when no --out was given. */
  text: string | null;
}

/**
 * Write the work list of a run. CSV goes to the file `out`; issues go to the directory `out`,
 * one file per line whose first line is the title and the rest the body. Without `out` the text
 * goes to standard output. Nothing is written into the run: a file added there would no longer
 * match its seal.
 */
export async function exportWorkList(options: { run: string; format: string | undefined; out?: string }): Promise<ExportResult> {
  if (!EXPORT_FORMATS.includes(options.format as ExportFormat)) throw new Error(`export verwacht --format ${EXPORT_FORMATS.join(" of ")}`);
  const format = options.format as ExportFormat;
  const evaluation = await readEvaluation(resolve(options.run, "evaluation.json"));
  // Decisions count from the signature on, as in the report.
  const after = signatureIsCurrent(evaluation) ? { decisions: (await loadDecisions(options.run, evaluation.defects)).decisions, rechecks: loadRechecks(options.run).checked } : null;
  const { lines, leftOutNl } = workList(evaluation, after);
  const repairs = lines.filter((line) => line.kind === "herstellen").length;
  const counted = { format, repairs, checks: lines.length - repairs, leftOutNl };
  if (format === "csv") {
    const text = workListCsv(lines);
    if (!options.out) return { ...counted, written: [], text };
    await writeFile(options.out, text);
    return { ...counted, written: [options.out], text: null };
  }
  const blocks = workListIssues(evaluation, lines);
  if (!options.out) return { ...counted, written: [], text: issuesMarkdown(blocks) };
  await mkdir(options.out, { recursive: true });
  const written: string[] = [];
  for (const block of blocks) {
    const path = join(options.out, `${block.id}.md`);
    await writeFile(path, `# ${block.title}\n\n${block.body}`);
    written.push(path);
  }
  return { ...counted, written, text: null };
}
