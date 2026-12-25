import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/*
 * How Dutch and Belgian audit firms read a criterion together (#969). They keep it in issues with
 * a label: agreed, still open, or no agreement. `toolbox/data/shared-readings.json` has the issues
 * a procedure of loep refers to; `scripts/shared-readings.ts` compares it with the source.
 */

export type SharedRepository = "NL-BE" | "notulen-obnl";

export interface SharedReading {
  repository: SharedRepository;
  number: number;
  criterion: string;
  /** The label of the issue, as the source has it; null when it has none or nobody looked. */
  label: string | null;
  /** Whether the firms disagree. The minutes have no labels, so this is not read from the label. */
  disputed: boolean;
  statusNl: string;
}

export interface SharedReadings {
  sourceNl: string;
  /** The day the labels were last compared with the source; null when they never were. */
  checkedOn: string | null;
  repositories: Record<SharedRepository, string>;
  readings: SharedReading[];
  /** Issues someone looked at that belong to no procedure, so the check does not name them again. */
  elsewhere: Record<SharedRepository, number[]>;
}

export const SHARED_READINGS_FILE = fileURLToPath(new URL("../../data/shared-readings.json", import.meta.url));
export const SHARED_READINGS = JSON.parse(readFileSync(SHARED_READINGS_FILE, "utf8")) as SharedReadings;

/** How a procedure and a finding name an issue: "NL-BE #39". */
export const readingName = (reading: Pick<SharedReading, "repository" | "number">): string => `${reading.repository} #${reading.number}`;

export const readingUrl = (reading: Pick<SharedReading, "repository" | "number">, readings: SharedReadings = SHARED_READINGS): string => `${readings.repositories[reading.repository]}/issues/${reading.number}`;

const NAMED = /\b(NL-BE|notulen-obnl)[ ,]*(?:issues? )?(#?\d+\b(?:(?:, | en )#?\d+\b)*)/g;

/** The issues a text names: "NL-BE #39", and as procedures wrote it before, "NL-BE, issues 23 en 24". */
export function readingsNamedIn(text: string): Pick<SharedReading, "repository" | "number">[] {
  const named = [...text.matchAll(NAMED)].flatMap(([, repository, numbers]) => numbers!.match(/\d+/g)!.map((number) => ({ repository: repository as SharedRepository, number: Number(number) })));
  return named.filter((entry, index) => named.findIndex((other) => readingName(other) === readingName(entry)) === index);
}

/** The disputed readings a finding rests on: those of its own criterion that it names, as the procedure asks. */
export function disputedReadingsOf(finding: { criterion: string; titleNl: string; observedNl: string; impactNl: string; fixNl: string }, readings: SharedReadings = SHARED_READINGS): SharedReading[] {
  const named = new Set(readingsNamedIn([finding.titleNl, finding.observedNl, finding.impactNl, finding.fixNl].join("\n")).map(readingName));
  return readings.readings.filter((reading) => reading.disputed && reading.criterion === finding.criterion && named.has(readingName(reading)));
}

/** The text of the section "## Gedeelde lezing" of a procedure; null when it has none. */
export function sharedReadingSection(body: string): string | null {
  const match = /^## Gedeelde lezing\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(body);
  return match ? match[1]! : null;
}

/** Where a procedure and the list differ: an issue one of them lacks, or another status. */
export function sharedReadingProblems(procedure: { id: string; body: string }, readings: SharedReadings = SHARED_READINGS): string[] {
  const listed = readings.readings.filter((reading) => reading.criterion === procedure.id);
  const section = sharedReadingSection(procedure.body) ?? "";
  const problems = listed.filter((reading) => !section.includes(`- ${readingName(reading)} (${reading.statusNl}): `)).map((reading) => `the section "## Gedeelde lezing" has no line "- ${readingName(reading)} (${reading.statusNl}): ..."`);
  for (const named of readingsNamedIn(procedure.body)) if (!listed.some((reading) => readingName(reading) === readingName(named))) problems.push(`${readingName(named)} is not in toolbox/data/shared-readings.json for ${procedure.id}`);
  return problems;
}

/** An issue as the source has it now. */
export interface SourceIssue {
  number: number;
  title: string;
  labels: string[];
}

export const STATUS_LABELS = ["Consensus", "Feedback gevraagd", "Consensus onduidelijk"] as const;

/** The status label of an issue, whole: "Consensus" is also the start of "Consensus onduidelijk". */
export function statusLabelOf(issue: SourceIssue): string | null {
  const labels = issue.labels.map((label) => label.trim().toLowerCase());
  return STATUS_LABELS.find((status) => labels.includes(status.toLowerCase())) ?? null;
}

export interface ReadingDifferences {
  /** Readings in the list with another label at the source, or an issue that is gone there. */
  changed: { reading: SharedReading; now: string | null; gone: boolean }[];
  /** Issues at the source that are not in the list, nor marked as belonging to no procedure. */
  unknown: { issue: SourceIssue; label: string | null; criteria: string[] }[];
}

/** What changed at the source since the list was made, for one repository. */
export function readingDifferences(repository: SharedRepository, issues: SourceIssue[], readings: SharedReadings = SHARED_READINGS): ReadingDifferences {
  const here = readings.readings.filter((reading) => reading.repository === repository);
  const known = new Set([...here.map((reading) => reading.number), ...(readings.elsewhere[repository] ?? [])]);
  const changed = here.flatMap((reading) => {
    const issue = issues.find((entry) => entry.number === reading.number);
    const now = issue ? statusLabelOf(issue) : null;
    return !issue || now !== reading.label ? [{ reading, now, gone: !issue }] : [];
  });
  const unknown = issues
    .filter((issue) => !known.has(issue.number))
    .sort((a, b) => a.number - b.number)
    .map((issue) => ({ issue, label: statusLabelOf(issue), criteria: [...new Set([issue.title, ...issue.labels].join(" ").match(/\b[1-4]\.\d\.\d{1,2}\b/g) ?? [])] }));
  return { changed, unknown };
}
