import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pageLabels, readJson, sha256File } from "./canonical.ts";
import { compare, type Comparison, type ReferenceAudit } from "./compare.ts";
import type { CriterionOutcome, Evaluation } from "./evaluation.ts";
import { fixtureOff } from "./fixtures.ts";
import { REPO_ROOT } from "./procedures.ts";

/*
 * A run on one of loep's own test sites knows what the site holds: the defects are built in, and the
 * key in toolbox/fixtures says where. An evaluation of such a run is laid against that key while it is
 * made, so a judgement that drifts from it shows up in the report itself instead of after four
 * decisions were read by hand (#781).
 *
 * A real site has no key, so nothing here runs for it and its evaluation does not depend on a fixture.
 */

/** The comparison, with where the key came from: the run's own record of how it stands against the built-in defects. */
export interface KeyCheck extends Comparison {
  /** The key, relative to the repository, so a reader can open it. */
  referenceNl: string;
  /** The hash of the key as it was then: a key changes between versions. Absent in evaluations from before it was kept. */
  referenceSha256?: string;
  /** Every finding of the run next to the places the key names. Absent in evaluations from before this was counted. */
  unfounded?: Unfounded;
}

/** The findings on places where the key has no defect: how many of all findings, and which. */
export interface Unfounded {
  findings: number;
  outside: { id: string; criterion: string; titleNl: string; pages: string[] }[];
}

/** The addresses a key means with one place: "alle" for every page, or one or more paths or addresses. */
function keyPages(page: string, baseUrl: string): Set<string> | null {
  if (page === "alle") return null;
  return new Set(page.split(", ").map((path) => new URL(path, baseUrl).href));
}

/** A defect of the key as far as a finding can be held against it by code: its criteria, and its pages or null for every page. */
function placeOf(entry: NonNullable<ReferenceAudit["findings"]>[number], baseUrl: string): { id: string; criteria: Set<string>; pages: Set<string> | null } {
  return { id: entry.id, criteria: new Set([entry.criterion, ...(entry.alsoCriteria ?? [])]), pages: keyPages(entry.page, baseUrl) };
}

/** Every finding of a run with the addresses it lies on. */
function findingsAt(evaluation: Evaluation): { finding: Evaluation["criteria"][number]["findings"][number]; at: string[] }[] {
  const { baseUrl } = evaluation.site;
  const { items, documents = [] } = evaluation.sample;
  const findings = evaluation.criteria.flatMap((criterion) => criterion.findings);
  // As wide as the findings write them (see deriveDefects): "P04" also in a sample of eight pages.
  const used = findings.flatMap((finding) => finding.locations).map((location) => /^P(\d+)$/.exec(location.page)?.[1]?.length ?? 0);
  const labels = pageLabels(items.length, Math.max(0, ...used));
  // A finding in an embedded window lies on the pages it is embedded in: that is where the key names it.
  const addresses = new Map<string, string[]>([
    ...items.map((item, index): [string, string[]] => [labels[index]!, [item.url, ...item.aliases, ...(item.embeddedOn ?? [])]]),
    ...documents.map((document): [string, string[]] => [document.label, [document.url]]),
  ]);
  return findings.map((finding) => ({ finding, at: finding.locations.flatMap((location) => addresses.get(location.page) ?? []).map((url) => new URL(url, baseUrl).href) }));
}

const onThePlace = (defect: ReturnType<typeof placeOf>, { finding, at }: ReturnType<typeof findingsAt>[number]): boolean =>
  defect.criteria.has(finding.criterion) && (defect.pages === null || at.some((url) => defect.pages!.has(url)));

/**
 * The findings that the key does not know: no defect of the key has both the criterion (its own, or one it also
 * touches) and one of the pages of the finding. The comparison per criterion cannot show these. A false finding
 * under a criterion that fails with reason elsewhere on the site looks the same there as a right one. This reads
 * pages and not selectors, so a false finding next to a built-in defect of the same criterion on the same page
 * counts as founded: the count is a lower bound.
 */
export function unfoundedOf(evaluation: Evaluation, reference: ReferenceAudit): Unfounded {
  const defects = (reference.findings ?? []).map((entry) => placeOf(entry, evaluation.site.baseUrl));
  const all = findingsAt(evaluation);
  const outside = all.filter((entry) => !defects.some((defect) => onThePlace(defect, entry))).map((entry) => entry.finding);
  return { findings: all.length, outside: outside.map((finding) => ({ id: finding.id, criterion: finding.criterion, titleNl: finding.titleNl, pages: [...new Set(finding.locations.map((location) => location.page))] })) };
}

/**
 * The other way round: per defect of the key whether a finding of the run stands on its place. As coarse as
 * `unfoundedOf`, so a defect without one is missed for certain, and one with it is not yet found for certain.
 */
export function defectsOnPlace(evaluation: Evaluation, reference: ReferenceAudit): Map<string, boolean> {
  const all = findingsAt(evaluation);
  return new Map((reference.findings ?? []).map((entry) => {
    const defect = placeOf(entry, evaluation.site.baseUrl);
    return [entry.id, all.some((finding) => onThePlace(defect, finding))];
  }));
}

/**
 * The key of the site this run measures, or null. The run lives in `<home>/<slug>/<date>`, and the key
 * of a test site is named after that slug. The address has to be that of the test site too, so a site
 * of a real owner that was given the same slug never gets a key (#781).
 */
export async function keyCheckFor(runDir: string, evaluation: Evaluation): Promise<KeyCheck | null> {
  const slug = basename(dirname(resolve(runDir)));
  if (fixtureOff(slug, evaluation.site.baseUrl) === null) return null;
  const relative = join("toolbox", "fixtures", `reference-${slug}.json`);
  const file = join(REPO_ROOT, relative);
  if (!existsSync(file)) return null;
  const reference = await readJson<ReferenceAudit>(file);
  return { ...compare(evaluation, reference), unfounded: unfoundedOf(evaluation, reference), referenceNl: relative, referenceSha256: await sha256File(file) };
}

/** Whether the run's judgement differs from the key anywhere: a missed defect or one the key does not know. */
export function keyCheckDeviates(keyCheck: KeyCheck): boolean {
  return keyCheck.missed.length > 0 || keyCheck.onlyOurs.length > 0;
}

function titleNl(evaluation: Evaluation, id: string): string {
  const title = evaluation.criteria.find((criterion) => criterion.id === id)?.titleNl;
  return title === undefined ? id : `${id} ${title}`;
}

/** What a run says where the key names a defect: a sentence, not a label, so the report reads as prose. */
const OUR_OUTCOME_NL: Record<Exclude<CriterionOutcome, "failed">, string> = {
  passed: "zegt dat het criterium voldoet",
  inapplicable: "verklaart het criterium niet van toepassing",
  cantTell: "kon het criterium niet bepalen",
  untested: "heeft het criterium niet beoordeeld",
};

function percent(value: number | null): string {
  return value === null ? "geen" : `${Math.round(value * 100)}%`;
}

/**
 * What the run found of the key, in sentences a reader of the report follows: the share of the
 * built-in defects it caught, and every criterion where the two differ, with both outcomes.
 */
export function keyCheckLinesNl(keyCheck: KeyCheck, evaluation: Evaluation): string[] {
  const inKey = keyCheck.bothFailed.length + keyCheck.missed.length;
  const caught =
    inKey === 0
      ? "De sleutel noemt bij deze site geen gebrek."
      : `De sleutel noemt bij ${inKey === 1 ? "één criterium" : `${inKey} criteria`} een gebrek, en deze run keurt er ${keyCheck.bothFailed.length} van af (${percent(keyCheck.recall)}).`;
  const lines: string[] = [keyCheckDeviates(keyCheck) ? caught : `${caught} Geen criterium wordt afgekeurd dat de sleutel niet noemt.`];
  for (const entry of keyCheck.missed) {
    const ours = entry.ours === "failed" ? "keurt het criterium ook af" : OUR_OUTCOME_NL[entry.ours];
    lines.push(`${titleNl(evaluation, entry.id)}: de sleutel noemt hier een gebrek, en deze run ${ours}.`);
  }
  if (keyCheck.onlyOurs.length > 0) {
    const one = keyCheck.onlyOurs.length === 1;
    const list = keyCheck.onlyOurs.map((id) => titleNl(evaluation, id)).join("; ");
    lines.push(`Deze run keurt ${one ? "een criterium af dat" : `${keyCheck.onlyOurs.length} criteria af die`} de sleutel niet noemt: ${list}. ${one ? "Dat is een valse melding, of een gebrek dat er per ongeluk in zit." : "Dat zijn valse meldingen, of gebreken die er per ongeluk in zitten."}`);
  }
  const { unfounded } = keyCheck;
  if (unfounded !== undefined && unfounded.findings > 0) {
    const { findings, outside } = unfounded;
    const share = percent(outside.length / findings);
    lines.push(
      outside.length === 0
        ? `Bevindingen op een plek waar de sleutel geen gebrek noemt: 0 van de ${findings} (${share}).`
        : `Bevindingen op een plek waar de sleutel geen gebrek noemt: ${outside.length} van de ${findings} (${share}). Het gaat om ${outside.map((finding) => `${finding.criterion} op ${finding.pages.join(", ")} (${finding.titleNl})`).join("; ")}.`,
    );
  }
  return lines;
}
