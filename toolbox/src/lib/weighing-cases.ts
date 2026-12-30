import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AffectedGroup } from "./groups.ts";
import type { Consequence } from "./weighing.ts";

/**
 * Defects that come back often, with what happens to a group. A case holds for the criteria it names and for no
 * other: in a list for all criteria together an agent took the case of a neighbour for a finding it did not fit.
 */
export interface FixedCase {
  id: string;
  criteria: string[];
  /** When a finding is this case. */
  whenNl: string;
  /** What happens to these groups. Empty: the deviation hinders no group. Another group is never hit harder than the hardest of these. */
  groups: Partial<Record<AffectedGroup, Consequence>>;
  whyNl?: string;
}

const data = JSON.parse(readFileSync(fileURLToPath(new URL("../../data/weighing-cases.json", import.meta.url)), "utf8")) as { sourceNl: string; cases: FixedCase[] };

export const FIXED_CASES: FixedCase[] = data.cases;

export const casesFor = (criterionId: string): FixedCase[] => FIXED_CASES.filter((entry) => entry.criteria.includes(criterionId));
