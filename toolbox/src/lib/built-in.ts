import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "./canonical.ts";
import type { ReferenceAudit } from "./compare.ts";
import type { Evaluation } from "./evaluation.ts";
import { fixtureAt, FIXTURES } from "./fixtures.ts";
import { defectsOnPlace, unfoundedOf } from "./keycheck.ts";
import { REPO_ROOT } from "./procedures.ts";

/*
 * What a run on a test site of a measurement did with each built-in defect, by name, for the sheet of the run. The
 * ids come from the keys in toolbox/fixtures, never from the run's own words. It is worked out when the sheet is
 * made and not written into the run: an evaluation that names the defects a run missed would tell the next agent
 * that reads it where to look.
 */

/** What a comparer said of a built-in defect, and of a finding of ours without a counterpart, in the words of the sheet. */
const DEFECT_RULING: Record<string, string> = { gevonden: "found", deels: "partly", "gemist-bewijs-beoordeling": "missed", "gemist-bewijs-dossier": "missed", "gemist-geen-bewijs": "missed", "niet-meer-aanwezig": "gone", "buiten-bereik": "outOfReach" };
const OWN_RULING: Record<string, string> = { terecht: "right", discutabel: "debatable", onterecht: "wrong" };
export const DEFECT_RULINGS = [...new Set(Object.values(DEFECT_RULING))];
const DEFECT_ID = /^\d\.\d\.\d{1,2}-[a-z0-9-]{1,60}$/;
const MOMENT = /^\d{4}-\d{2}-\d{2}T[\d:.]{5,15}Z$/;
const ROUNDS = ["a", "b"] as const;

export interface BuiltIn {
  /** The slug of the test site. */
  site: string;
  /** When the run started, to put the measurements of a site in order. The day stays off the sheet of any other site. */
  measuredAt: string | null;
  /**
   * Every defect of the key. `onPlace`: whether a finding stands under its criterion on one of its pages. That is read
   * by code, so it may be a finding about something else there. Null when the run had another key than the one loep
   * has now. `a` and `b`: what each comparer said, null without them.
   */
  defects: { id: string; onPlace: boolean | null; a: string | null; b: string | null }[];
  /** All findings, and those on a place where the key has no defect. Null when the run had another key. */
  findings: { total: number; outsideKey: number | null };
  /** What each comparer said of the findings without a counterpart in the key. Null without them. */
  withoutCounterpart: Record<(typeof ROUNDS)[number], { right: number; debatable: number; wrong: number }> | null;
}

interface Rulings {
  reference: { id: string; class: string }[];
  ours: { class: string }[];
}

/** What the two comparers of `compare --findings` said, or null: only both, checked, and about this evaluation. */
function comparersOf(runDir: string, evaluationText: string): { ids: string[]; a: Rulings; b: Rulings } | null {
  const dir = join(runDir, "compare");
  const text = (name: string): string | null => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : null);
  const inputText = text("invoer.json");
  if (inputText === null) return null;
  try {
    const input = JSON.parse(inputText) as { evaluationSha256?: string; audit?: { kind?: string }; reference: { id: string }[] };
    if (input.audit?.kind !== "answer-key" || input.evaluationSha256 !== sha256(evaluationText)) return null;
    const [a, b] = ROUNDS.map((round): Rulings | null => {
      const [ruling, stamp] = [text(`${round}.json`), text(`${round}.stamp.json`)];
      if (ruling === null || stamp === null) return null;
      const checked = JSON.parse(stamp) as { inputSha256?: string; classificationSha256?: string };
      return checked.inputSha256 === sha256(inputText) && checked.classificationSha256 === sha256(ruling) ? (JSON.parse(ruling) as Rulings) : null;
    });
    return a && b ? { ids: input.reference.map((entry) => entry.id), a, b } : null;
  } catch {
    // empty: a comparison that cannot be read is no comparison, and the sheet says so with null
    return null;
  }
}

/** The part of a sheet about the built-in defects. Null for anything but a test site of a measurement. */
export function builtInOf(runDir: string, evaluationText: string, baseUrl: string | undefined, startedAt?: string): BuiltIn | null {
  const evaluation = JSON.parse(evaluationText) as Evaluation;
  const fixture = fixtureAt(baseUrl ?? evaluation.site?.baseUrl);
  if (fixture === null) return null;
  const keyText = readFileSync(join(REPO_ROOT, "toolbox", "fixtures", `reference-${fixture.slug}.json`), "utf8");
  const reference = JSON.parse(keyText) as ReferenceAudit;
  const now = (JSON.parse(readFileSync(join(REPO_ROOT, "toolbox", "package.json"), "utf8")) as { version: string }).version;
  // A run from before the hash of its key was kept: the same version of loep has the same key.
  const keyOfRun = evaluation.keyCheck?.referenceSha256;
  const sameKey = (keyOfRun === undefined ? evaluation.toolchain?.toolbox?.version === now : keyOfRun === sha256(keyText)) && evaluation.sample?.items !== undefined;
  const onPlace = sameKey ? defectsOnPlace(evaluation, reference) : null;
  const comparers = comparersOf(runDir, evaluationText);
  const said = (round: (typeof ROUNDS)[number], id: string): string | null => DEFECT_RULING[comparers?.[round].reference.find((entry) => entry.id === id)?.class ?? ""] ?? null;
  const own = (round: Rulings): { right: number; debatable: number; wrong: number } => {
    const counts = { right: 0, debatable: 0, wrong: 0 };
    for (const entry of round.ours) if (Object.hasOwn(OWN_RULING, entry.class)) counts[OWN_RULING[entry.class] as keyof typeof counts] += 1;
    return counts;
  };
  // The ids the comparers had are those of the key at that time. Without them and under another key: no list, not a wrong one.
  const ids = (comparers?.ids ?? (sameKey ? (reference.findings ?? []).map((entry) => entry.id) : [])).filter((id) => DEFECT_ID.test(id));
  return {
    site: fixture.slug,
    measuredAt: [startedAt, evaluation.evaluatedAt].find((at) => at !== undefined && MOMENT.test(at)) ?? null,
    defects: ids.map((id) => ({ id, onPlace: onPlace?.get(id) ?? null, a: said("a", id), b: said("b", id) })),
    findings: { total: evaluation.criteria.reduce((sum, criterion) => sum + (criterion.findings?.length ?? 0), 0), outsideKey: sameKey ? unfoundedOf(evaluation, reference).outside.length : null },
    withoutCounterpart: comparers && { a: own(comparers.a), b: own(comparers.b) },
  };
}

/** What is wrong with this part of a sheet: a site or a defect that is no name of loep's own, or a ruling it does not know. */
export function builtInProblems(builtIn: BuiltIn): string[] {
  const problems: string[] = [];
  if (!FIXTURES.some((fixture) => fixture.slug === builtIn.site)) problems.push("een testsite die loep niet kent, in builtIn");
  if (builtIn.defects.some((defect) => !DEFECT_ID.test(defect.id))) problems.push("een naam die geen ingebouwd gebrek is, in builtIn");
  if (builtIn.defects.some((defect) => [defect.a, defect.b].some((ruling) => ruling !== null && !DEFECT_RULINGS.includes(ruling)))) problems.push("een oordeel dat loep niet kent, in builtIn");
  return problems;
}
