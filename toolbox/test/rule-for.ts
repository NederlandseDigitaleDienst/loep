import { readFileSync } from "node:fs";
import { decisionRuleOutcomes, type Outcome } from "../src/lib/verdict.ts";

/** A decision rule of the procedure that gives this outcome: a verdict in a test names a real one, as `check-verdict` asks. */
export function ruleFor(criterion: string, outcome: Outcome): string {
  const procedure = readFileSync(new URL(`../../procedures/${criterion}.md`, import.meta.url), "utf8");
  const rule = [...decisionRuleOutcomes(procedure)].find(([, outcomes]) => outcomes.includes(outcome))?.[0];
  if (rule === undefined) throw new Error(`the procedure of ${criterion} has no decision rule that gives "${outcome}"`);
  return rule;
}
