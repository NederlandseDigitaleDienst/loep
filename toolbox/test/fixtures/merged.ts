import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkMerge, type MergeCheck } from "../../src/commands/merge.ts";
import type { PairAnswer } from "../../src/lib/same-defect.ts";

interface Shown {
  id: string;
  fixNl: string;
}
/** Which repair leaves nothing of the other finding: of the first of the pair, of the second, of both or of none. */
export type Repairs = (first: string, second: string) => "first" | "second" | "both" | "none";

/** Write the answers to the parts that were given and have none yet, as the agent does. */
export function answerPairs(dir: string, repairs: Repairs): void {
  const input = join(dir, "tasks", "samenvoeg");
  for (const name of readdirSync(input).filter((entry) => /^deel-\d+\.json$/.test(entry))) {
    const output = join(dir, "verdicts", "samenvoeg", name);
    if (existsSync(output)) continue;
    const part = JSON.parse(readFileSync(join(input, name), "utf8")) as { pairs: { pair: string; first: Shown; second: Shown }[] };
    const pairs = part.pairs.map(({ pair, first, second }): PairAnswer => {
      const which = repairs(first.id, second.id);
      const after = (finding: Shown, covers: boolean) => (covers ? { leftNl: "niets", quoteNl: finding.fixNl } : { leftNl: "Het andere onderdeel is nog niet hersteld." });
      return { pair, afterFirst: after(first, which === "first" || which === "both"), afterSecond: after(second, which === "second" || which === "both") };
    });
    writeFileSync(output, JSON.stringify({ pairs }));
  }
}

/** Answer part after part until the check has no next one, finds a problem, or asks for a new agent. */
export async function mergeAsAgent(dir: string, repairs: Repairs): Promise<MergeCheck> {
  for (;;) {
    answerPairs(dir, repairs);
    const check = await checkMerge(dir);
    if (check.next === null || check.next.handOver) return check;
  }
}
