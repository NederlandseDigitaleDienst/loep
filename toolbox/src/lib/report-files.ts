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

/** The files of the concept report that are there, each with its hash. */
export async function reportHashes(runDir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const name of REPORT_FILES) if (existsSync(join(runDir, name))) files[name] = await sha256File(join(runDir, name));
  return files;
}
