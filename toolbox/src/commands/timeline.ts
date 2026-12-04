import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { NO_TIMES_NL, readTimeline, renderTimeline, TIMELINE_PAGE } from "../lib/timeline-html.ts";

/**
 * `audit timeline`: draw the timeline of a run into `tijdlijn.html` in the run (#933). It only reads the run;
 * the page stays there, outside the seal, and goes into no report or run sheet.
 */
export function timeline(runDir: string): { path: string; commands: number; noTimesNl: string } {
  const path = join(runDir, TIMELINE_PAGE);
  writeFileSync(path, renderTimeline(runDir));
  return { path, commands: readTimeline(runDir).length, noTimesNl: NO_TIMES_NL };
}
