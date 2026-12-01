import { groupRuns } from "./process.ts";
import type { Choice } from "./backend.ts";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { writeAtomic } from "./atomic.ts";

/*
 * What loep knows about each site, kept outside the run. `loep audit seal` hashes the evidence in a run folder and
 * `loep audit verify` fails on evidence nobody wrote there, so loep never writes in a run: progress, questions and
 * transcripts live in .loep/, next to the backlog. The state is a convenience for `status` and for the next
 * start; the run and vraag.md are the truth, and a state that disagrees with them loses.
 */

export type Phase = "nieuw" | "loopt" | "vraagt" | "klaar" | "fout" | "gepauzeerd";

export const PHASES_NL: Record<Phase, string> = {
  nieuw: "nog niet begonnen",
  loopt: "loopt",
  vraagt: "wacht op een mens",
  klaar: "klaar",
  fout: "gestopt met een fout",
  gepauzeerd: "gepauzeerd",
};

/** What the regie asked a person, and the command that answers it. */
export interface Question {
  textNl: string;
  command: string | null;
}

/** The checkout a run was started from: plugin version, git describe and the commit. */
export interface Version {
  plugin: string;
  describe: string;
  sha: string;
  /** A short hash of the changes that were not committed, empty for a clean checkout; absent in a state of an older loep. */
  changes?: string;
}

export interface SiteState {
  slug: string;
  phase: Phase;
  run: string | null;
  startedAt: string | null;
  updatedAt: string;
  /** The last thing the regie was doing, as the stream showed it ("gate", "Workflow stap 6, 34 van 150"). */
  step: string | null;
  question: Question | null;
  version: Version | null;
  /** What the run started with; a resume on anything else is refused. Null before the first start. */
  choice: Choice | null;
  /** What the earlier runs of this site started with, by run folder: after `--new` those can still be worked on. Null when nobody knows. */
  earlierChoices: Record<string, Choice | null>;
  /** The process of loep that runs this site, so a lock left by a killed process is recognised as stale. */
  pid: number | null;
  /**
   * The process of the regie itself. A `kill -9` on loep leaves the regie running, and the state would
   * then say the work stopped while a second start would put a second regie in the same run.
   */
  regiePid: number | null;
  /** When that regie started, so a pid that came back for another process is not mistaken for it. */
  regieSince: string | null;
  /** How often loep continued this run after a regie stopped without a question and without a seal. */
  continues: number;
  /** The report files that were copied out of the run, under a name with the site and the day. */
  handouts: string[];
  /** What a person did through loep (answer, sign, decide, statement) since the regie stopped, for the next resume. */
  humanNl: string | null;
  /**
   * What a person said that went to the regie that runs now. It stays until that regie asks something, is done
   * or is stopped, so a crash or a regie that never started does not lose it.
   */
  toldNl: string | null;
  /**
   * The lowest free space of this episode: what a run saw while the disk was below the floor, until a look
   * found it above the floor again. A look that finds more room than that does not overwrite it. Null when
   * there is no warning. This is the warning for the person that `loep status` shows (#783). The floor of
   * that moment is kept with it, because a run can have been started with another `LOEP_MIN_FREE_GB` than
   * the one that reads the state now.
   */
  lowSpaceGb: number | null;
  /** The floor the run was under when it saw that free space; null when there is no warning. */
  lowSpaceFloorGb: number | null;
}

export interface State {
  sites: Record<string, SiteState>;
}

export function emptySite(slug: string): SiteState {
  return { slug, phase: "nieuw", run: null, startedAt: null, updatedAt: new Date().toISOString(), step: null, question: null, version: null, choice: null, earlierChoices: {}, pid: null, regiePid: null, regieSince: null, continues: 0, handouts: [], humanNl: null, toldNl: null, lowSpaceGb: null, lowSpaceFloorGb: null };
}

export function readState(path: string): State {
  // A state file that does not parse costs a status line, not a run: the run folder says more anyway.
  return readStateStrict(path) ?? { sites: {} };
}

/**
 * The state, or null when the file is there and does not parse. A missing file is an empty state: loep
 * has not written anything yet. `status` may forget a broken file; a watch may not, because a state
 * that disappears under a run is not a run that never began (#768).
 */
export function readStateStrict(path: string): State | null {
  if (!existsSync(path)) return { sites: {} };
  try {
    // Valid JSON that is no state is as unreadable as broken JSON: taken for empty, it would be overwritten.
    const { sites } = JSON.parse(readFileSync(path, "utf8")) as Partial<State>;
    return sites !== null && typeof sites === "object" && !Array.isArray(sites) ? { sites } : null;
  } catch {
    return null;
  }
}

/** The one thing to say about a state that does not read: what is in it is nowhere else. */
export const brokenStateNl = (path: string): string =>
  `de stand in ${path} is niet te lezen; herstel het bestand. Verwijder het niet: daarin staat waarop elke run draait en welke regie nog loopt`;

/**
 * The state, for whoever is about to start or write something. A file that does not parse is an error: what
 * a run works with and which regie still runs is only there, and taking it for empty would lose both for
 * every site (#787).
 */
export function readStateOrThrow(path: string): State {
  const state = readStateStrict(path);
  if (state === null) throw new Error(brokenStateNl(path));
  return state;
}

export function writeState(path: string, state: State): void {
  writeAtomic(path, `${JSON.stringify(state, null, 2)}\n`);
}

export function siteState(state: State, slug: string): SiteState {
  // A state written by an older loep lacks the fields added since; the empty site says what they are.
  return { ...emptySite(slug), ...state.sites[slug], slug };
}

/** Wait without a timer, for the short lock around the state file. */
const pauseSync = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** A lock older than this belongs to a writer that is gone, or to one that is suspended. */
const STATE_LOCK_STALE_MS = 10_000;
/** Longer than the stale threshold, so a writer waits for a takeover instead of giving up before one. */
const STATE_LOCK_DEADLINE_MS = 30_000;

/**
 * Hold the state file while one site is changed in it. Two loep that run sites beside each other both
 * write the whole file back, and without this the second write drops the first (#759). The lock is a file
 * next to it, so it works between processes; one left by a process that died is taken over after ten seconds.
 *
 * The holder writes a token in the file and releases only that token. A holder that fell asleep for longer
 * than the stale threshold has lost the lock to another writer by the time it wakes, and must not throw
 * that writer's lock away. Its snapshot can still land over the newer one; the token keeps the lock itself
 * in the hands of the writer that owns it.
 */
export function withStateLock<T>(path: string, body: () => T): T {
  const lock = `${path}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  const token = `${process.pid}-${randomUUID()}`;
  const deadline = Date.now() + STATE_LOCK_DEADLINE_MS;
  for (;;) {
    try {
      const handle = openSync(lock, "wx", 0o600);
      try {
        writeSync(handle, `${token}\n`);
      } finally {
        closeSync(handle);
      }
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > STATE_LOCK_STALE_MS) {
          // Move the stale file to a name of our own before removing it: two waiters that both saw it stale
          // would otherwise both unlink the same path, and the second would remove the fresh lock of the first.
          const moved = `${lock}.${process.pid}-${randomUUID()}.stale`;
          renameSync(lock, moved);
          unlinkSync(moved);
        }
      } catch {
        // Another waiter moved the stale lock first, or it went away; the next attempt takes the lock.
      }
      if (Date.now() > deadline) throw new Error(`de staat is vergrendeld (${lock}); een ander loep schrijft er nu in`);
      pauseSync(50);
    }
  }
  try {
    return body();
  } finally {
    releaseStateLock(lock, token);
  }
}

/** Let go of the state lock, but only when it is still the one this writer took. */
export function releaseStateLock(lock: string, token: string): void {
  try {
    if (readFileSync(lock, "utf8").trim() === token) unlinkSync(lock);
  } catch {
    // The lock went away, or another writer took it over as stale; either way it is not ours to remove.
  }
}

/** Change what loep knows about one site and write it back. */
export function updateSite(path: string, slug: string, patch: Partial<SiteState>): SiteState {
  return changeSite(path, slug, () => patch);
}

/**
 * Change one site by what it is now, in one step: `decide` sees the state nobody else can write, and an
 * error from it leaves everything as it was.
 */
export function changeSite(path: string, slug: string, decide: (now: SiteState) => Partial<SiteState>): SiteState {
  return withStateLock(path, () => {
    const state = readStateOrThrow(path);
    const now = siteState(state, slug);
    const next: SiteState = { ...now, ...decide(now), slug, updatedAt: new Date().toISOString() };
    state.sites[slug] = next;
    writeState(path, state);
    return next;
  });
}

export interface RunnerLock {
  pid: number;
  host: string;
  since: string;
  slug: string | null;
}

/** Whether a process of this machine still runs. A process of another user answers EPERM, and that is alive too. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** When a process started, as `ps` says it; null when `ps` cannot say. */
export function processStart(pid: number): Date | null {
  try {
    const text = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, LC_ALL: "C" } }).trim();
    const start = new Date(text);
    return text === "" || Number.isNaN(start.getTime()) ? null : start;
  } catch {
    return null;
  }
}

/**
 * Whether the process that wrote something at `since` still runs. A pid alone is not enough: after a
 * reboot or a long time the number comes back for another process, and a lock or a state of a loep
 * that is long gone would then hold everything up. A process that started after it wrote cannot be
 * the one that wrote; `ps` gives the start to the second, hence the second of slack.
 */
export function stillRuns(pid: number, since: string): boolean {
  if (!alive(pid)) return false;
  const start = processStart(pid);
  const written = new Date(since).getTime();
  return start === null || Number.isNaN(written) || start.getTime() <= written + 1000;
}

/**
 * Whether the process that was running this site is gone while the state still says it runs. A kill
 * leaves nothing behind to write "gestopt", so the state has to be read against the process list;
 * otherwise `status` claims a run of hours is still going.
 */
export function isGone(site: SiteState): boolean {
  return site.phase === "loopt" && (site.pid === null || !stillRuns(site.pid, site.updatedAt));
}

/**
 * Whether the regie of this site still runs. It outlives a loep that was killed with a signal it cannot
 * catch, and a run that still has a regie must not get a second one: two regies in one run write the
 * same evidence.
 */
export function regieRuns(site: SiteState): boolean {
  if (site.regiePid === null || site.regieSince === null) return false;
  // Without its leader the group can still hold the agent that a start script left behind. While it does,
  // no other process gets its number.
  return alive(site.regiePid) ? stillRuns(site.regiePid, site.regieSince) : groupRuns(site.regiePid);
}

/** The stand of a site in one phrase, for `list` and `status`. */
export function standNl(site: SiteState): string {
  if (isGone(site)) return regieRuns(site) ? "loopt zonder loep" : "proces weg";
  return PHASES_NL[site.phase];
}

export function readLock(path: string): RunnerLock | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<RunnerLock>;
    if (typeof parsed.pid !== "number" || typeof parsed.since !== "string") return null;
    return { pid: parsed.pid, host: typeof parsed.host === "string" ? parsed.host : "", since: parsed.since, slug: typeof parsed.slug === "string" ? parsed.slug : null };
  } catch {
    return null;
  }
}

/**
 * Take the lock of the runner. One loep runs sites at a time; a lock of a process that is gone is taken
 * over. The file is created exclusively, so two loep that start at the same moment cannot both get it.
 * The host is said in the message but decides nothing: macOS changes its host name with the network,
 * and a live loep on this machine then still holds the lock.
 */
export function acquireLock(path: string, slug: string | null): { ok: true; stale: RunnerLock | null } | { ok: false; lock: RunnerLock } {
  const content = `${JSON.stringify({ pid: process.pid, host: hostname(), since: new Date().toISOString(), slug } satisfies RunnerLock, null, 2)}\n`;
  mkdirSync(dirname(path), { recursive: true });
  let stale: RunnerLock | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = openSync(path, "wx", 0o600);
      try {
        writeSync(handle, content);
      } finally {
        closeSync(handle);
      }
      return { ok: true, stale };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const current = readLock(path);
    if (current && current.pid !== process.pid && stillRuns(current.pid, current.since)) return { ok: false, lock: current };
    // A lock of a process that is gone, or one that does not read (a loep killed while writing it).
    stale = current;
    try {
      unlinkSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const current = readLock(path);
  if (current) return { ok: false, lock: current };
  throw new Error(`het slot ${path} is niet te pakken`);
}

export function releaseLock(path: string): void {
  const current = readLock(path);
  if (current && current.pid === process.pid && existsSync(path)) unlinkSync(path);
}
