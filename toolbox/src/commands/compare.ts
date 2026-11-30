import { join } from "node:path";
import { readJson, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { compare, comparisonMarkdown, type Comparison, type ReferenceAudit } from "../lib/compare.ts";
import type { Evaluation } from "../lib/evaluation.ts";

/*
 * `loep dev compare`: a finished run next to a reference an audit already concluded. The comparison
 * itself sits in lib/compare.ts, because a run on a test site makes it while it evaluates (#781).
 */

export * from "../lib/compare.ts";

export async function compareRun(runDir: string, referencePath: string, outDir: string): Promise<Comparison> {
  const evaluation = await readJson<Evaluation>(join(runDir, "evaluation.json"));
  const reference = await readJson<ReferenceAudit>(referencePath);
  const comparison = compare(evaluation, reference);
  await writeJson(join(outDir, "vergelijking.json"), comparison);
  await writeFileAtomic(join(outDir, "vergelijking.md"), comparisonMarkdown(comparison, evaluation, reference));
  return comparison;
}
