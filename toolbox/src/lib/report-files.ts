import { existsSync } from "node:fs";
import { join } from "node:path";
import { sha256File } from "./canonical.ts";
import { REPORT_DIR } from "./seal.ts";

/*
 * The concept report and what a signature says about it. The report is a derivative of
 * `evaluation.json` and stands outside the seal; the hashes kept here and in the signature are
 * what make the report the person read checkable without sealing the renderer.
 */

/** The files of the concept report, in the order the reader meets them. */
export const REPORT_FILES = [`${REPORT_DIR}/rapport.md`, `${REPORT_DIR}/rapport.html`, `${REPORT_DIR}/rapport.pdf`, `${REPORT_DIR}/rapport-kort.pdf`] as const;

/** What `render` records next to the concept report: the evaluation it came from, and a hash of every file it wrote. */
export interface ReportManifest {
  evaluationSha256: string;
  renderedAt: string;
  files: Record<string, string>;
}

/** The file `render` leaves in `report/`, so `sign` can tell a report that changed after the render from the one it read. */
export const REPORT_MANIFEST = `${REPORT_DIR}/render.json`;

/**
 * The first version of loep whose `render` records the report in `report/render.json`. From this
 * version on a report that `render` made always has it, so its absence means the record was
 * removed or the report was never rendered here.
 */
export const REPORT_MANIFEST_SINCE = "0.41.0";

/** Whether a version a run's manifest names is at or after `floor`. */
export function versionAtLeast(version: string, floor: string): boolean {
  const parts = (text: string): number[] => text.replace(/^v/, "").split(/[.+-]/).map((part) => Number.parseInt(part, 10) || 0);
  const have = parts(version);
  const need = parts(floor);
  for (let index = 0; index < 3; index += 1) {
    if ((have[index] ?? 0) !== (need[index] ?? 0)) return (have[index] ?? 0) > (need[index] ?? 0);
  }
  return true;
}

/**
 * The files of the concept report that are there, each with its hash. The cutouts in
 * `report/uitsneden/` are left out on purpose: the PDF and the HTML that the signer reads have
 * their bytes inside the file that is hashed here, so a changed cutout changes a report file and
 * is seen. Only the Markdown links to them, and that is the source the report was made from, not
 * what a signer reads. Hashing every cutout would also tie the signature to files that the next
 * render makes again from the same pictures.
 */
export async function reportHashes(runDir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const name of REPORT_FILES) if (existsSync(join(runDir, name))) files[name] = await sha256File(join(runDir, name));
  return files;
}
