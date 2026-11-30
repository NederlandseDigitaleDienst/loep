import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, readJson, writeJson } from "./canonical.ts";
import { underSeal } from "./seal.ts";
import { maskText } from "./secrets.ts";

/**
 * The time between two navigations to the same host that a run was given at `inventory`
 * (`--navigation-delay <seconds>`), for a site that refuses connections after a number of page
 * loads in a short time. It holds for the inventory itself, check-site, the sweep and the sessions
 * of the agents. A run without it keeps the default pace. A 429 makes the run go slower too (see
 * `slowRunAfter429`), for the rest of the run and also after the pause.
 */

/** The pace a 429 leaves the run with: twice what it had, and at least this many milliseconds between two navigations (#749). */
export const SLOW_AFTER_429_MS = 5000;

/** A 429 made the run go slower: when the site asked, which origin asked, and the pace from then on. */
export interface SlowMark {
  at: string;
  origin: string;
  /** Milliseconds between two navigations to one host from then on. */
  delayMs: number;
}

/** Something that spaces navigations and can be told to go slower: `Politeness` of a session process or of the sweep. */
export interface Slowable {
  slowTo(delayMs: number): void;
}

const manifestPath = (runDir: string): string => join(runDir, "manifest.json");

const readManifestSync = (runDir: string): Record<string, unknown> | null => {
  const path = manifestPath(runDir);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
};

const slowMarkOf = (manifest: Record<string, unknown>): SlowMark | null => {
  const mark = manifest.slowedAfter429;
  if (mark === null || typeof mark !== "object") return null;
  const entry = mark as Partial<SlowMark>;
  return typeof entry.at === "string" && typeof entry.origin === "string" && typeof entry.delayMs === "number" && Number.isFinite(entry.delayMs) && entry.delayMs >= 0
    ? { at: entry.at, origin: entry.origin, delayMs: entry.delayMs }
    : null;
};

/** Parse `--navigation-delay`: seconds, a number of 0 or more, given back as milliseconds. */
export function parseNavigationDelay(value: string): number {
  const seconds = Number(value);
  if (value.trim() === "" || !Number.isFinite(seconds) || seconds < 0 || seconds > 600) throw new Error(`--navigation-delay is een aantal seconden tussen 0 en 600, zoals 3 of 2.5; "${value}" is dat niet`);
  return Math.round(seconds * 1000);
}

/** The 429 that made this run go slower, or null when the run kept its pace. */
export function runSlowedBy429(runDir: string): SlowMark | null {
  const manifest = readManifestSync(runDir);
  return manifest === null ? null : slowMarkOf(manifest);
}

/**
 * The time between two navigations to this run, in milliseconds; null when it has none. A 429 that made the
 * run go slower wins over the pace the run was given, so check-site, the sweep and the sessions all keep it.
 */
export function runNavigationDelayMs(runDir: string): number | null {
  const manifest = readManifestSync(runDir);
  if (manifest === null) return null;
  const slowed = slowMarkOf(manifest);
  if (slowed !== null) return slowed.delayMs;
  const delay = manifest.navigationDelayMs;
  return typeof delay === "number" && Number.isFinite(delay) && delay >= 0 ? delay : null;
}

/**
 * The site answered 429: from now on the run goes slower, also after the pause is over. The pace doubles,
 * and is at least SLOW_AFTER_429_MS: a site that asks for less traffic gets fewer navigations a second,
 * instead of the same pace that made it refuse (#749). The first 429 of a run decides it; a later one does
 * not double it again, because a file that keeps answering 429 would then make every next page wait longer
 * than the run has. Noted with the run, so a new process and the report use it too.
 * The pace from then on, or null when there is no manifest to note it in or the run was slowed before.
 */
export function slowRunAfter429(runDir: string, origin: string, now: number = Date.now()): number | null {
  const manifest = readManifestSync(runDir);
  const path = manifestPath(runDir);
  // A sealed run is evidence and stays as it was sealed.
  if (manifest === null || slowMarkOf(manifest) !== null || underSeal(path)) return null;
  const previous = typeof manifest.navigationDelayMs === "number" && Number.isFinite(manifest.navigationDelayMs) && manifest.navigationDelayMs >= 0 ? manifest.navigationDelayMs : 0;
  const delayMs = Math.max(previous * 2, SLOW_AFTER_429_MS);
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, maskText(path, canonicalJson({ ...manifest, slowedAfter429: { at: new Date(now).toISOString(), origin, delayMs } })));
    renameSync(temporary, path);
  } catch {
    return null;
  }
  return delayMs;
}

/** Store the delay with the run, or take it away: an inventory without the flag is a run at the default pace. */
export async function recordNavigationDelay(runDir: string, delayMs: number | null): Promise<void> {
  const path = join(runDir, "manifest.json");
  if (!existsSync(path) && delayMs === null) return;
  const { navigationDelayMs: _previous, ...manifest } = existsSync(path) ? await readJson<Record<string, unknown>>(path) : ({} as Record<string, unknown>);
  await writeJson(path, delayMs === null ? manifest : { ...manifest, navigationDelayMs: delayMs });
}

const secondsNl = (ms: number): string => {
  const seconds = ms / 1000;
  return `${Number.isInteger(seconds) ? String(seconds) : String(seconds).replace(".", ",")} seconden`;
};

/** What the report says about a run that a 429 made go slower, or null when the run kept its pace (#749). */
export function slowedAfter429Nl(runDir: string): string | null {
  const mark = runSlowedBy429(runDir);
  if (mark === null) return null;
  return `De site vroeg om minder verkeer: na een 429 op ${mark.at.slice(0, 10)} om ${new Date(mark.at).toTimeString().slice(0, 5)} ging het onderzoek met ${secondsNl(mark.delayMs)} tussen twee navigaties verder.`;
}

/** The run's delay as a partial set of limits, to lay over the defaults and under what was asked for explicitly. */
export function runPace(runDir: string): { navigationDelayMs?: number } {
  const delay = runNavigationDelayMs(runDir);
  return delay === null ? {} : { navigationDelayMs: delay };
}
