import { existsSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, readJson, writeJson } from "./canonical.ts";
import { underSeal } from "./seal.ts";
import { maskText } from "./secrets.ts";

/**
 * The time between two navigations to the same host that a run was given at `inventory`
 * (`--navigation-delay <seconds>`), for a site that refuses connections after a number of page
 * loads in a short time. It holds for the inventory itself, check-site, the sweep and the sessions
 * of the agents. A run without it keeps the default pace. A 429 makes the run go slower too (see
 * `slowRunAfter429`), for the rest of the run and also after the pause. So do connections the site
 * refuses or resets, and a firewall that refuses pages (#978).
 */

/** The pace a 429 leaves the run with: twice what it had, and at least this many milliseconds between two navigations (#749). */
export const SLOW_AFTER_429_MS = 5000;

/**
 * The least pace after a 429 in this process. Only the regression check of the sweep lowers it, for the fixture on this
 * machine: its 429 is a case of its own, and five seconds per navigation for the rest of the check made it the
 * slowest job of the CI (#927). No command and no flag reaches it; a measurement of a site always uses SLOW_AFTER_429_MS.
 */
let slowAfter429Ms = SLOW_AFTER_429_MS;

/** Lower the least pace after a 429 for the fixture of the regression check; null puts SLOW_AFTER_429_MS back. */
export function setSlowAfter429MsForFixture(delayMs: number | null): void {
  slowAfter429Ms = delayMs ?? SLOW_AFTER_429_MS;
}

/**
 * In the run: the 429 that made it go slower, with the moment, the origin and the pace from then on. A file of its
 * own and not a field of `manifest.json`: every step rewrites the manifest from a copy it read before, and a 429
 * that lands in that window would be erased again (#749, review).
 */
export const SLOWED_FILE = "slowed-after-429.json";

/** What made the run go slower: a 429, connections the site refused or reset, or a firewall that refused pages with 401 or 403 (#978). */
export type SlowReason = "429" | "connection" | "refused";

/** Something made the run go slower: when the site asked, which origin asked, and the pace from then on. */
export interface SlowMark {
  at: string;
  origin: string;
  /** Milliseconds between two navigations to one host from then on. */
  delayMs: number;
  /** Absent for a 429. */
  reason?: Exclude<SlowReason, "429">;
}

/** Something that spaces navigations and can be told to go slower: `Politeness` of a session process or of the sweep. */
export interface Slowable {
  slowTo(delayMs: number): void;
}

const manifestPath = (runDir: string): string => join(runDir, "manifest.json");
const slowedPath = (runDir: string): string => join(runDir, SLOWED_FILE);

const readManifestSync = (runDir: string): Record<string, unknown> | null => {
  const path = manifestPath(runDir);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
};

/** The mark as read from the run; null for anything that is not one, also a file that cannot be read. */
const slowMarkOf = (value: unknown): SlowMark | null => {
  if (value === null || typeof value !== "object") return null;
  const entry = value as Partial<SlowMark>;
  return typeof entry.at === "string" && typeof entry.origin === "string" && typeof entry.delayMs === "number" && Number.isFinite(entry.delayMs) && entry.delayMs >= 0
    ? { at: entry.at, origin: entry.origin, delayMs: entry.delayMs, ...(entry.reason === "connection" || entry.reason === "refused" ? { reason: entry.reason } : {}) }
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
  const path = slowedPath(runDir);
  if (!existsSync(path)) return null;
  try {
    return slowMarkOf(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return null;
  }
}

/**
 * The time between two navigations to this run, in milliseconds; null when it has none. A 429 that made the
 * run go slower wins over the pace the run was given, so check-site, the sweep and the sessions all keep it.
 */
export function runNavigationDelayMs(runDir: string): number | null {
  const slowed = runSlowedBy429(runDir);
  if (slowed !== null) return slowed.delayMs;
  const manifest = readManifestSync(runDir);
  if (manifest === null) return null;
  const delay = manifest.navigationDelayMs;
  return typeof delay === "number" && Number.isFinite(delay) && delay >= 0 ? delay : null;
}

/**
 * The site answered 429: from now on the run goes slower, also after the pause is over. The interval between two
 * navigations doubles, and is at least SLOW_AFTER_429_MS: a site that asks for less traffic gets fewer navigations
 * a second, instead of the same pace that made it refuse (#749). The first 429 of a run decides it; a later one does
 * not double it again, because a file that keeps answering 429 would then make every next page wait longer
 * than the run has. Noted in the run, so a new process and the report use it too.
 * The pace from then on, also when the run cannot take the mark (as on a full disk: this process goes slower all
 * the same); null only when the run was slowed before, so there is nothing new to tell.
 */
export function slowRunAfter429(runDir: string, origin: string, now: number = Date.now(), reason: SlowReason = "429"): number | null {
  if (runSlowedBy429(runDir) !== null) return null;
  const previous = runNavigationDelayMs(runDir) ?? 0;
  const delayMs = Math.max(previous * 2, slowAfter429Ms);
  const path = slowedPath(runDir);
  // A sealed run is evidence and stays as it was sealed.
  if (underSeal(path) === null) {
    const temporary = `${path}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, maskText(path, canonicalJson({ at: new Date(now).toISOString(), origin, delayMs, ...(reason === "429" ? {} : { reason }) })));
      renameSync(temporary, path);
    } catch {
      try {
        unlinkSync(temporary);
      } catch {
        // Nothing was written, or it is already gone.
      }
    }
  }
  return delayMs;
}

/**
 * Store the delay with the run, or take it away: an inventory without the flag is a run at the default pace.
 * A fresh inventory is a fresh start for the same folder, so a 429 that made an earlier run here go slower does
 * not hold for this one, and does not win over the pace it was given now (#749, review).
 */
export async function recordNavigationDelay(runDir: string, delayMs: number | null): Promise<void> {
  rmSync(slowedPath(runDir), { force: true });
  const path = join(runDir, "manifest.json");
  if (!existsSync(path) && delayMs === null) return;
  const { navigationDelayMs: _previous, ...manifest } = existsSync(path) ? await readJson<Record<string, unknown>>(path) : ({} as Record<string, unknown>);
  await writeJson(path, delayMs === null ? manifest : { ...manifest, navigationDelayMs: delayMs });
}

const secondsNl = (ms: number): string => {
  const seconds = ms / 1000;
  return `${Number.isInteger(seconds) ? String(seconds) : String(seconds).replace(".", ",")} seconden`;
};

const dateNl = (at: Date): string => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;

/** What the report says about a run that a 429 made go slower, or null when the run kept its pace (#749). */
export function slowedAfter429Nl(runDir: string): string | null {
  const mark = runSlowedBy429(runDir);
  if (mark === null) return null;
  // Date and time from the same clock: the run notes the moment in UTC, the reader reads it in the time of the machine.
  const at = new Date(mark.at);
  const why = mark.reason === "connection" ? "De site verbrak of weigerde verbindingen: vanaf" : mark.reason === "refused" ? "De site weigerde pagina's met 401 of 403 (een firewall of botfilter): vanaf" : "De site vroeg om minder verkeer: na een 429 op";
  return `${why} ${dateNl(at)} om ${at.toTimeString().slice(0, 5)} ging het onderzoek met ${secondsNl(mark.delayMs)} tussen twee navigaties verder.`;
}

/** The run's delay as a partial set of limits, to lay over the defaults and under what was asked for explicitly. */
export function runPace(runDir: string): { navigationDelayMs?: number } {
  const delay = runNavigationDelayMs(runDir);
  return delay === null ? {} : { navigationDelayMs: delay };
}
