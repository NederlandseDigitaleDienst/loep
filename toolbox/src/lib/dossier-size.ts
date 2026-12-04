import { buildDossier } from "./dossier.ts";
import { chunksOf, nameOf, partsOf, valueAt } from "./dossier-view.ts";
import type { Procedure } from "./procedures.ts";
import type { RunData } from "./rundata.ts";

/*
 * How much of a context window a dossier takes. A judge reads the dossier with `loep dossier`, in the
 * compact form, so that is what is counted: every part read in full, as if the judge read them all.
 * The window of the smallest model a measurement runs on is 240.000 tokens (VLAM); next to the
 * dossier it has to hold the task, the procedure, the candidates, and the work itself: screenshots,
 * answers to commands and the verification. The dossier gets less than a third of the window, so the
 * work keeps more than half of it (#852).
 */

/** Characters per token, counted on the low side: JSON with Dutch text, selectors and paths cuts into short pieces. */
export const CHARS_PER_TOKEN = 3;
/** The most tokens one dossier may take, read in full in the compact form. */
export const DOSSIER_TOKEN_CEILING = 75_000;

export interface DossierSize {
  chars: number;
  tokens: number;
  /** The parts by size, largest first, in the names `loep dossier` takes. */
  parts: { name: string; chars: number }[];
}

/** The size of a dossier as a judge reads it: every part in the compact form of `loep dossier`. */
export function dossierSize(dossier: Record<string, unknown>): DossierSize {
  const parts = partsOf(dossier)
    .map((path) => ({ name: nameOf(dossier, path), chars: chunksOf(valueAt(dossier, path)).join("\n").length }))
    .sort((a, b) => b.chars - a.chars);
  const chars = parts.reduce((sum, part) => sum + part.chars, 0);
  return { chars, tokens: Math.ceil(chars / CHARS_PER_TOKEN), parts };
}

/** Every dossier of a run that takes more than the ceiling, with its largest parts, in words for whoever looks into it. */
export function dossierSizeProblems(run: RunData, procedures: Procedure[], ceiling = DOSSIER_TOKEN_CEILING): string[] {
  return procedures.flatMap((procedure) => {
    const size = dossierSize(buildDossier(run, procedure));
    if (size.tokens <= ceiling) return [];
    const largest = size.parts.slice(0, 4).map((part) => `${part.name} ${Math.ceil(part.chars / CHARS_PER_TOKEN)}`).join(", ");
    return [`het dossier van ${procedure.id} is ongeveer ${size.tokens} tokens, meer dan de grens van ${ceiling} (toolbox/src/lib/dossier-size.ts); de grootste onderdelen in tokens: ${largest}`];
  });
}
