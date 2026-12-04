import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { PageData, RunData } from "./rundata.ts";

/**
 * On a page without a dark colour scheme the sweep's dark screenshot is the same file as the light one, byte for byte.
 * A judge who opens both looks at the same picture twice, at the cost of a whole image in its context (#818). The dossier
 * then names only the light one and says that the dark one is the same: that the page has no dark scheme is evidence too.
 */
export const DARK_SAME_AS_LIGHT_NL =
  "Bij een pagina met `darkSameAsLight` is de donkere schermafbeelding byte voor byte gelijk aan de lichte. De pagina heeft dan geen eigen donker kleurenschema, en er staat geen `dark` bij. Open alleen `light`, en schrijf bij het donkere schema dat de pagina er hetzelfde uitziet.";

const same = new Map<string, boolean>();

/** Whether two files hold the same bytes. A file that is not there is never the same: then nothing is left out. */
export function sameBytes(first: string, second: string): boolean {
  let key: string;
  try {
    const [a, b] = [statSync(first), statSync(second)];
    if (a.size !== b.size) return false;
    key = [first, second, a.size, a.ino, a.mtimeMs, b.ino, b.mtimeMs].join("\n");
  } catch {
    return false;
  }
  const known = same.get(key);
  if (known !== undefined) return known;
  const result = readFileSync(first).equals(readFileSync(second));
  same.set(key, result);
  return result;
}

/** The dark screenshot of a page as the dossier lists it: its path, or that it is the same as the light one. */
export function darkScreenshot(run: Pick<RunData, "dir">, page: Pick<PageData, "dir">): { dark: string; darkSameAsLight?: undefined } | { dark?: undefined; darkSameAsLight: true } {
  const dark = `${page.dir}/screenshot-dark.png`;
  return sameBytes(join(run.dir, page.dir, "screenshot-light.png"), join(run.dir, dark)) ? { darkSameAsLight: true } : { dark };
}
