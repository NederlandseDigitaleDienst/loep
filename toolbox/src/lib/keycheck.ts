import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { readJson } from "./canonical.ts";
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
  return { ...compare(evaluation, reference), referenceNl: relative };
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
  return lines;
}
