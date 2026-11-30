import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../lib/canonical.ts";
import { siteOrigins, type OriginSource } from "../lib/origins.ts";
import { runSlowedBy429, slowRunAfter429, type Slowable } from "../lib/pace.ts";
import { trialFetch } from "../lib/writes.ts";

/** An origin the session process stopped asking anything, because the site said so or kept failing. */
export interface BlockadeEntry {
  origin: string;
  /**
   * `429`: the site answered "too many requests". `failures`: navigations to it failed again and again while other origins loaded.
   * `outage`: navigations to it failed again and again and nothing else of the site loaded meanwhile: the site, or the connection of this machine, is down.
   */
  reason: "429" | "failures" | "outage";
  at: string;
  /** Until when requests are refused: the pause of this entry. Null for the rest of the run, which only a 429 on a navigation causes, and only after the pauses together are spent. */
  until: string | null;
  /** The address that gave the answer or failed last. */
  url: string;
  /** An outage only: when the site answered again. Until then an outage refuses after its pause too, while one request asks whether the site is back. */
  back?: string;
  /** A 429 only, and only when it is false: the answer came on a file of a page, not on the page itself, so it pauses and never ends the run. */
  navigation?: boolean;
  /** A lasting 429 only: the seconds of pauses the origin got before it was given up, so the report does not claim pauses of an entry of an older run, which had none. */
  waited?: number;
  /**
   * A 429 only, and only when it is true: the pause came from the doubling, not from a Retry-After the site
   * named. Only these count toward the next one: three short pauses the site asked for may not make the
   * fourth, without a header, forty minutes.
   */
  doubled?: boolean;
}

/** In the run, so that a new session process keeps refusing, and evaluate and the report can say it. */
export const BLOCKADES_FILE = "blockades.json";
/** Navigations to one origin that may fail in a row before it is left alone: for a pause when another origin of the site loads meanwhile, and as an outage when nothing else does. */
export const MAX_FAILED_NAVIGATIONS = 3;
/**
 * The default of `pause()`, and what a file of a page gets after the pauses of an hour are spent: a minute, so a page
 * still gets the rest of its files without waiting five minutes for one of them.
 */
export const SHORT_RETRY_AFTER_SECONDS = 60;
/**
 * After failed navigations the origin is paused, not given up: a site that is slow for a while under
 * the load of the sessions answers again later. The pause doubles each time the same origin fails again, up to the longest.
 */
export const FAILURE_PAUSE_SECONDS = 300;
export const LONGEST_FAILURE_PAUSE_SECONDS = 2400;
/**
 * A 429 is a pause as well, and not the end of the run. A Retry-After up to this many seconds is taken
 * as it is; a longer one, or none, gets the doubling below. A site that asks a day is not taken at its word.
 */
export const LONGEST_RETRY_AFTER_SECONDS = 900;
/**
 * Without a usable Retry-After the same doubling as after failed navigations: 5 minutes, 10, 20, and so on,
 * up to an hour of pauses together per origin. Only a navigation that still gets 429 after that hour gives the
 * origin up for the rest of the run; a subresource, such as a font, pauses and never ends the run.
 */
export const TOO_MANY_PAUSE_SECONDS = 300;
export const LONGEST_TOO_MANY_PAUSE_SECONDS = 2400;
export const TOO_MANY_BUDGET_SECONDS = 3600;
/** How long the one request after the pause of an outage waits for an answer. */
export const PROBE_SECONDS = 30;

/** Whether the site answers at this address: any answer counts, also a 404 or a 503; only no connection or no answer in time does not. */
export type Probe = (url: string) => Promise<boolean>;

const probeSite: Probe = async (url) => {
  try {
    const response = await trialFetch(url, { redirect: "manual", signal: AbortSignal.timeout(PROBE_SECONDS * 1000) });
    await response.body?.cancel();
    return true;
  } catch {
    return false;
  }
};

/** When an entry stops refusing, in milliseconds; null when it refuses for the rest of the run. A failures entry of an older run without an end ends one pause after it was noted. */
export function endOf(entry: BlockadeEntry): number | null {
  if (entry.until !== null) return Date.parse(entry.until);
  return entry.reason === "failures" ? Date.parse(entry.at) + FAILURE_PAUSE_SECONDS * 1000 : null;
}

/** That an entry refuses for the rest of the run. */
export const isLasting = (entry: BlockadeEntry): boolean => endOf(entry) === null;

/** The origin of an address, with a socket counted as its http(s) twin; null for an address without one. */
function originOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "ws:") parsed.protocol = "http:";
    if (parsed.protocol === "wss:") parsed.protocol = "https:";
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

/** Seconds a Retry-After asks for: a number of seconds or a date. Null when there is none or it cannot be read. */
export function retryAfterSeconds(value: string | undefined, now: number): number | null {
  if (value === undefined) return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number(text);
  const date = Date.parse(text);
  return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - now) / 1000));
}

const timeOfDay = (iso: string): string => new Date(iso).toTimeString().slice(0, 5);

const whyNl = (entry: BlockadeEntry): string =>
  entry.reason === "429"
    ? `${entry.origin} antwoordde om ${timeOfDay(entry.at)} met 429 (te veel verzoeken)`
    : entry.reason === "outage"
      ? `storing van de site: ${entry.origin} antwoordt niet, ${MAX_FAILED_NAVIGATIONS} navigaties op rij kregen geen antwoord of geen verbinding (de laatste om ${timeOfDay(entry.at)}) en in die tijd laadde niets anders van de site`
      : `${MAX_FAILED_NAVIGATIONS} navigaties naar ${entry.origin} op rij mislukten (de laatste om ${timeOfDay(entry.at)}) terwijl andere adressen wel laadden`;

/** What an agent does during an outage: it is no point "niet bereikbaar", and the task comes back. */
export const OUTAGE_STOP_NL = 'Dit is geen "niet bereikbaar" en geen bevinding: meet niet verder, schrijf geen oordeel, stop je sessie en antwoord alleen met "storing van de site". De opdracht komt terug als de site weer antwoordt';

/** Why a request to a blocked origin is refused, and what the agent writes about what it could not measure. */
export function refusalNl(entry: BlockadeEntry): string {
  const why = whyNl(entry);
  const end = endOf(entry);
  if (entry.reason === "outage" && end !== null && end <= Date.now()) return `${why}. De pauze is om: loep kijkt nu met één verzoek of de site terug is. Wacht een halve minuut en doe dit dan opnieuw`;
  if (entry.reason === "outage") return `${why}. Loep vraagt de site niets tot ${new Date(end!).toTimeString().slice(0, 8)} en kijkt dan met één verzoek of ze terug is. ${OUTAGE_STOP_NL}`;
  if (end !== null && entry.reason === "failures") return `${why}; loep vraagt daar niets tot ${new Date(end).toTimeString().slice(0, 8)} en probeert het daarna opnieuw. Meet intussen wat zonder die site kan, en doe dit daarna opnieuw`;
  if (end !== null && entry.reason === "429") return `${why}; loep vraagt daar niets tot ${new Date(end).toTimeString().slice(0, 8)}, omdat de site om minder verkeer vroeg. Doe dit daarna opnieuw`;
  if (end !== null) return `${why}; loep vraagt daar niets tot ${new Date(end).toTimeString().slice(0, 8)}. Doe het daarna opnieuw`;
  return `${why}${entry.reason === "429" ? afterPausesNl(entry) : ""}; loep vraagt daar de rest van de run niets meer (${BLOCKADES_FILE} in de run). Schrijf wat daardoor niet te meten is als open punt: "niet bereikbaar: <adres>, ${entry.origin} weigerde vanaf ${timeOfDay(entry.at)}"`;
}

/** A page or document that was not asked for, because the site refused the evaluation for the rest of the run or for a pause. */
export class OriginBlocked extends Error {
  constructor(url: string, entry: BlockadeEntry) {
    super(isLasting(entry) ? `${url} is niet opgevraagd: ${whyNl(entry)}${entry.reason === "429" ? afterPausesNl(entry) : ""}; loep vraagt daar de rest van de run niets meer (${BLOCKADES_FILE} in de run)` : `${url} is niet opgevraagd: ${refusalNl(entry)}`);
    this.name = "OriginBlocked";
  }
}

/** What the session process noted about blocked origins, read from the run. Empty when nothing was blocked. */
export function readBlockades(runDir: string): BlockadeEntry[] {
  const path = join(runDir, BLOCKADES_FILE);
  if (!existsSync(path)) return [];
  try {
    return (JSON.parse(readFileSync(path, "utf8")) as { origins?: BlockadeEntry[] }).origins ?? [];
  } catch {
    return [];
  }
}

/**
 * The pauses an origin got before a 429 made loep give it up; nothing for an entry of an older
 * run, which gave up at once. They do not all grow: a pause the site gave a time for keeps that
 * length (#749, review).
 */
const afterPausesNl = (entry: BlockadeEntry): string =>
  entry.waited ? `, ook nog na pauzes van samen ${entry.waited >= 3600 ? "een uur" : `${Math.max(1, Math.round(entry.waited / 60))} minuten`}` : "";

const pausedBeforeNl = (entry: BlockadeEntry): string => (entry.waited ? `${afterPausesNl(entry)}, voor het laatst` : "");

/** That an origin refused the evaluation for the rest of the run, and from when: for the evidence gate and the limitations of the evaluation. */
export const refusedRunNl = (entry: BlockadeEntry): string =>
  `${entry.origin} heeft verzoeken van het onderzoek geweigerd: ${entry.reason === "429" ? `de site antwoordde met 429 (te veel verzoeken)${pausedBeforeNl(entry)}` : `${MAX_FAILED_NAVIGATIONS} navigaties op rij mislukten terwijl andere adressen wel laadden`} op ${entry.at.slice(0, 10)} om ${timeOfDay(entry.at)}. Daarna is daar niets meer gevraagd; wat daarna nog gemeten moest worden, is niet gemeten.`;

/** One line per origin for the limitations of the evaluation: that the site stopped answering, and from when. */
export function blockadesNl(runDir: string): string[] {
  const lasting = new Map<string, BlockadeEntry>();
  const paused = new Map<string, number>();
  const failing = new Map<string, number>();
  const down = new Map<string, BlockadeEntry[]>();
  for (const entry of readBlockades(runDir)) {
    if (isLasting(entry)) lasting.set(entry.origin, lasting.get(entry.origin) ?? entry);
    else if (entry.reason === "failures") failing.set(entry.origin, (failing.get(entry.origin) ?? 0) + 1);
    else if (entry.reason === "outage") down.set(entry.origin, [...(down.get(entry.origin) ?? []), entry]);
    else paused.set(entry.origin, (paused.get(entry.origin) ?? 0) + 1);
  }
  const times = (count: number): string => (count === 1 ? "één keer" : `${count} keer`);
  return [
    ...[...lasting.values()].map(refusedRunNl),
    ...[...paused.entries()].filter(([origin]) => !lasting.has(origin)).map(([origin, count]) => `${origin} antwoordde ${times(count)} met 429 (te veel verzoeken); het onderzoek wachtte dan een pauze af en vroeg het daarna opnieuw. Wat in die tijd niet kon worden gemeten, staat bij het criterium als niet bereikbaar.`),
    ...[...failing.entries()].filter(([origin]) => !lasting.has(origin)).map(([origin, count]) => `${origin} antwoordde ${times(count)} niet op ${MAX_FAILED_NAVIGATIONS} navigaties op rij; het onderzoek vroeg daar dan een tijd niets en ging daarna verder. Wat in die tijd niet kon worden gemeten, staat bij het criterium als niet bereikbaar.`),
    ...[...down.entries()].filter(([origin]) => !lasting.has(origin)).map(([origin, entries]) => {
      const back = entries.filter((entry) => entry.back).at(-1)?.back;
      return `${origin} had een storing: de site antwoordde niet vanaf ${entries[0]!.at.slice(0, 10)} om ${timeOfDay(entries[0]!.at)}, en het onderzoek wachtte ${times(entries.length)} een pauze af${back ? `; de site antwoordde weer om ${timeOfDay(back)}` : ""}. In die tijd is daar niets gevraagd.`;
    }),
  ];
}

/**
 * What `pending` says while the site has an outage, after one request for an outage whose pause is
 * over: no agent starts until the site answers. Null when it answers, as far as the run knows.
 */
export async function siteOutageNl(runDir: string, probe?: Probe): Promise<string | null> {
  if (!existsSync(join(runDir, BLOCKADES_FILE))) return null;
  const blockade = new Blockade(runDir, Date.now, probe);
  const down = await blockade.outages();
  if (down.length === 0) return null;
  const since = down.map((entry) => blockade.outageSince(entry.origin)!).sort()[0]!;
  const until = down.map((entry) => entry.until!).sort().at(-1)!;
  return `storing van de site: ${down.map((entry) => entry.origin).join(", ")} antwoordt sinds ${since.slice(0, 10)} ${timeOfDay(since)} niet (geen antwoord of geen verbinding). loep vraagt de site niets tot ${new Date(until).toTimeString().slice(0, 8)} en kijkt dan met één verzoek of ze terug is. Start geen agents en draai pending na die tijd opnieuw`;
}

/**
 * What `pending` says while the site asked for less traffic and the pause is not over: no agent starts
 * until then, because every page of the site would be refused anyway. A 429 of an embedded window of
 * another party pauses that window, not the run: only origins of the site count, as for an outage.
 * Null when no such pause is running.
 */
export function sitePauseNl(runDir: string, now = Date.now()): string | null {
  if (!existsSync(join(runDir, BLOCKADES_FILE))) return null;
  const own = originsOfSite(runDir);
  const running = readBlockades(runDir).filter((entry) => entry.reason === "429" && !isLasting(entry) && endOf(entry)! > now && (own === null || own.has(entry.origin)));
  if (running.length === 0) return null;
  const until = Math.max(...running.map((entry) => endOf(entry)!));
  const origins = [...new Set(running.map((entry) => entry.origin))].join(", ");
  return `de site vroeg om minder verkeer: ${origins} antwoordde met 429 (te veel verzoeken). loep vraagt de site niets tot ${new Date(until).toTimeString().slice(0, 8)} en gaat daarna weer verder. Start geen agents en draai pending na die tijd opnieuw`;
}

/**
 * The origins of the site that the session process stops asking anything: after a 429 (for a pause,
 * or for the rest of the run when the pauses are spent), for a pause after navigations to one origin
 * failed again and again while another origin loaded, and during an outage: navigations failed again
 * and again and nothing else loaded. An outage pauses longer each time, and after each pause one
 * request asks whether the site is back; until it answers, everything stays refused.
 * Shared by every session of the process, and kept in the run, so a new process goes on refusing.
 */
export class Blockade {
  private readonly runDir: string;
  private readonly now: () => number;
  private readonly probe: Probe;
  private readonly entries: BlockadeEntry[] = [];
  private readonly failures = new Map<string, { count: number; since: number }>();
  /** When each origin last loaded a navigation. */
  private readonly loadedOrigins = new Map<string, number>();
  /** The one request per origin that asks whether the site is back after the pause of an outage. */
  private readonly probing = new Map<string, Promise<void>>();
  /** What spaces the navigations of this process, so that a 429 can make it go slower (#749). */
  private readonly slowables = new Set<Slowable>();
  /** The slower pace already told to them, so the same one is not told twice. */
  private announcedPace = 0;
  /** When the file in the run last changed, as this process read it. */
  private seen = -1;
  /** The origins of the site, from the inventory; null without one. An embedded frame of another party can fail, but that is no outage of the site. */
  private readonly ownOrigins: Set<string> | null;

  constructor(runDir: string, now: () => number = Date.now, probe: Probe = probeSite) {
    this.runDir = runDir;
    this.now = now;
    this.probe = probe;
    this.ownOrigins = originsOfSite(runDir);
    this.sync();
  }

  /** Whether an outage of this origin is one of the site: always without an inventory. */
  private ofSite(origin: string): boolean {
    return this.ownOrigins === null || this.ownOrigins.has(origin);
  }

  /** Take in what another process noted: the sweep and the session process can run at the same time, and share the file. */
  private sync(): void {
    const changed = statSync(join(this.runDir, BLOCKADES_FILE), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (changed === this.seen) return;
    this.seen = changed;
    for (const entry of readBlockades(this.runDir)) {
      const own = this.entries.find((known) => known.origin === entry.origin && known.at === entry.at);
      if (!own) this.entries.push(entry);
      else if (entry.back && !own.back) own.back = entry.back;
    }
    // Another process may have noted the 429 that made the run go slower: it wrote the pace before the entry.
    this.announcePace();
  }

  /**
   * Let this spacing go slower with the run: a 429 makes every navigation of the rest of the run wait longer,
   * also those of sessions that are already open (#749). The returned function stops it. A run that a 429
   * slowed before this was called is passed on at once.
   */
  watchPace(slowable: Slowable): () => void {
    this.slowables.add(slowable);
    const pace = this.paceNow();
    if (pace !== null) {
      this.announcedPace = Math.max(this.announcedPace, pace);
      slowable.slowTo(pace);
    }
    return () => this.slowables.delete(slowable);
  }

  /** The pace the run is at: what a 429 noted, or what this process went to when the run could not note it. */
  private paceNow(): number | null {
    const noted = runSlowedBy429(this.runDir)?.delayMs ?? null;
    if (noted === null) return this.announcedPace > 0 ? this.announcedPace : null;
    return Math.max(noted, this.announcedPace);
  }

  /** Pass on the pace the run is noted to have, to every spacing that follows it, at most once. */
  private announcePace(): void {
    const pace = this.paceNow();
    if (pace !== null) this.tellPace(pace);
  }

  private tellPace(pace: number): void {
    if (pace <= this.announcedPace) return;
    this.announcedPace = pace;
    for (const slowable of this.slowables) slowable.slowTo(pace);
  }

  /** The outage entries of an origin since it last answered again, oldest first. */
  private outageOf(origin: string): BlockadeEntry[] {
    const outages = this.entries.filter((entry) => entry.origin === origin && entry.reason === "outage").sort((a, b) => a.at.localeCompare(b.at));
    return outages.slice(outages.findLastIndex((entry) => entry.back) + 1);
  }

  /** The entry that refuses a request to this address now, or null. After the pause of an outage this starts the one request that asks whether the site is back. */
  refuses(url: string): BlockadeEntry | null {
    const origin = originOf(url);
    if (!origin) return null;
    this.sync();
    const now = this.now();
    const refusing = this.entries.find((entry) => {
      const end = endOf(entry);
      return entry.origin === origin && !entry.back && (end === null || end > now);
    });
    if (refusing) return refusing;
    const outage = this.outageOf(origin).at(-1);
    if (!outage) return null;
    void this.probeOnce(outage);
    return outage;
  }

  /** Ask once whether the site is back after the pause of this outage: an answer ends the outage, none pauses it again, longer. */
  private probeOnce(outage: BlockadeEntry): Promise<void> {
    const running = this.probing.get(outage.origin);
    if (running) return running;
    const asked = this.probe(outage.url)
      .catch(() => false)
      .then((answered) => {
        this.sync();
        // Another process asked meanwhile and noted what it got.
        if (this.outageOf(outage.origin).at(-1) !== outage) return;
        if (answered) this.answered(outage);
        else this.noteOutage(outage.origin, outage.url);
      })
      // A run that is gone has nothing to note.
      .catch(() => undefined)
      .finally(() => this.probing.delete(outage.origin));
    this.probing.set(outage.origin, asked);
    return asked;
  }

  private answered(outage: BlockadeEntry): void {
    outage.back = new Date(this.now()).toISOString();
    this.write();
  }

  private noteOutage(origin: string, url: string): void {
    const seconds = Math.min(FAILURE_PAUSE_SECONDS * 2 ** this.outageOf(origin).length, LONGEST_FAILURE_PAUSE_SECONDS);
    const now = this.now();
    this.note({ origin, reason: "outage", at: new Date(now).toISOString(), until: new Date(now + seconds * 1000).toISOString(), url: url.slice(0, 300) });
  }

  /** The outages of the site now, after one request for each whose pause is over: what `pending` says, so no agent starts while the site is down. */
  async outages(): Promise<BlockadeEntry[]> {
    this.sync();
    const down: BlockadeEntry[] = [];
    for (const origin of new Set(this.entries.filter((entry) => entry.reason === "outage" && this.ofSite(entry.origin)).map((entry) => entry.origin))) {
      let outage = this.outageOf(origin).at(-1);
      if (outage && endOf(outage)! <= this.now()) {
        await this.probeOnce(outage);
        outage = this.outageOf(origin).at(-1);
      }
      if (outage) down.push(outage);
    }
    return down;
  }

  /** When the outage of this origin began: the first of its pauses since it last answered. */
  outageSince(origin: string): string | null {
    return this.outageOf(origin)[0]?.at ?? null;
  }

  /**
   * Wait out a pause of at most `longestSeconds`: by default a short one the site asked for; the sweep, which has no
   * agent waiting on it, also waits out a pause after failures. `deadlineMs` caps the whole wait, also when one short
   * pause follows another or a probe after an outage holds it: the entry that still refuses is returned then, so a route
   * handler never waits far past what the caller allows. The entry that refuses this address for longer, or null when it may be asked.
   */
  async pause(url: string, longestSeconds = SHORT_RETRY_AFTER_SECONDS, deadlineMs = Number.POSITIVE_INFINITY): Promise<BlockadeEntry | null> {
    const stopAt = this.now() + Math.max(0, deadlineMs);
    for (let entry = this.refuses(url); entry; entry = this.refuses(url)) {
      const end = endOf(entry);
      const left = stopAt - this.now();
      if (end === null || end - this.now() > longestSeconds * 1000 || left <= 0) return entry;
      const probe = this.probing.get(entry.origin);
      if (probe) {
        // The pause of an outage is over and its one question is on its way. Wait for that answer instead of asking
        // again every millisecond; the deadline still bounds how long the caller waits.
        await (Number.isFinite(left) ? Promise.race([probe, new Promise<void>((resolve) => setTimeout(resolve, left))]) : probe);
        continue;
      }
      const wait = Math.min(Math.max(0, end - this.now()), left);
      await new Promise<void>((resolve) => setTimeout(resolve, Math.max(1, wait)));
    }
    return null;
  }

  /** Entries noted since this time: what a command tells its agent. */
  since(time: number): BlockadeEntry[] {
    return this.entries.filter((entry) => Date.parse(entry.at) >= time);
  }

  /**
   * The site answered 429. A Retry-After of at most LONGEST_RETRY_AFTER_SECONDS is the pause itself; without one,
   * or with a longer one, the pause doubles from TOO_MANY_PAUSE_SECONDS, as after failed navigations. After a pause
   * the origin is asked again, and one that answers 429 again gets a longer pause; when the pauses together are spent
   * (TOO_MANY_BUDGET_SECONDS), a navigation that still gets 429 gives the origin up for the rest of the run. A
   * subresource, such as a font, only pauses: it never ends the run, and after the hour it pauses a minute at a time.
   * Either way the run goes slower from then on: the site asked for less traffic (#749).
   */
  tooMany(url: string, retryAfter: string | undefined, navigation = true): void {
    const origin = originOf(url);
    if (!origin || this.refuses(url)) return;
    const now = this.now();
    const at = new Date(now).toISOString();
    const cut = (seconds: number): BlockadeEntry => ({ origin, reason: "429", at, until: new Date(now + seconds * 1000).toISOString(), url: url.slice(0, 300), ...(navigation ? {} : { navigation: false }) });
    const paused = this.entries.filter((entry) => entry.origin === origin && entry.reason === "429" && entry.until !== null);
    const doubled = paused.filter((entry) => entry.doubled === true).length;
    const waited = paused.reduce((sum, entry) => sum + Math.max(0, (Date.parse(entry.until!) - Date.parse(entry.at)) / 1000), 0);
    const left = TOO_MANY_BUDGET_SECONDS - waited;
    const asked = retryAfterSeconds(retryAfter, now);
    // Before the entry of the pause, so that another process that sees the entry already sees the slower pace too.
    this.slow(origin, now);
    // A site that names no pause at all ("Retry-After: 0", or a date that has passed) asks to be asked again at
    // once; it gets the shortest pause there is, not five minutes.
    if (left > 0 && asked !== null && asked <= LONGEST_RETRY_AFTER_SECONDS) return this.note(cut(Math.min(Math.max(asked, 1), left)));
    if (left <= 0) {
      // The pauses are spent. A page that still gets 429 ends the asking for the rest of the run. A file of a page only pauses,
      // and then a short while: five minutes a page would make a run of fifty pages take hours without measuring more.
      this.note(navigation ? { origin, reason: "429", at, until: null, url: url.slice(0, 300), waited: Math.round(waited) } : cut(SHORT_RETRY_AFTER_SECONDS));
      return;
    }
    this.note({ ...cut(Math.min(TOO_MANY_PAUSE_SECONDS * 2 ** doubled, LONGEST_TOO_MANY_PAUSE_SECONDS, left)), doubled: true });
  }

  /**
   * The site asked for less traffic: the rest of the run goes slower, also after the pause (#749). Only an
   * origin of the site counts: a window of another party on a page asks nothing of the site. The pace is told to
   * this process even when the run cannot take the mark, as on a full disk: going slower is the point, noting it
   * only serves the next process and the report.
   */
  private slow(origin: string, now: number): void {
    if (!this.ofSite(origin)) return;
    const pace = slowRunAfter429(this.runDir, origin, now);
    if (pace !== null) this.tellPace(pace);
  }

  /** A navigation to this address loaded. */
  loaded(url: string): void {
    const origin = originOf(url);
    if (!origin) return;
    this.loadedOrigins.set(origin, this.now());
    this.failures.delete(origin);
    this.sync();
    const outage = this.outageOf(origin).at(-1);
    if (outage) this.answered(outage);
  }

  /** A navigation to this address did not load: the connection failed or no answer came. */
  failed(url: string): void {
    const origin = originOf(url);
    if (!origin || this.refuses(url)) return;
    const streak = this.failures.get(origin) ?? { count: 0, since: this.now() };
    streak.count++;
    this.failures.set(origin, streak);
    if (streak.count < MAX_FAILED_NAVIGATIONS) return;
    this.failures.delete(origin);
    // Something else of the site loaded meanwhile: this origin fails, not the site. Nothing else did: the site, or the network of this machine, is down.
    // An embedded frame of another party that fails is a pause for that frame, never an outage of the site.
    if (this.ofSite(origin) && ![...this.loadedOrigins].some(([other, at]) => other !== origin && at >= streak.since)) return this.noteOutage(origin, url);
    const before = this.entries.filter((entry) => entry.origin === origin && entry.reason === "failures").length;
    const seconds = Math.min(FAILURE_PAUSE_SECONDS * 2 ** before, LONGEST_FAILURE_PAUSE_SECONDS);
    const now = this.now();
    this.note({ origin, reason: "failures", at: new Date(now).toISOString(), until: new Date(now + seconds * 1000).toISOString(), url: url.slice(0, 300) });
  }

  private note(entry: BlockadeEntry): void {
    this.sync();
    this.entries.push(entry);
    this.write();
  }

  private write(): void {
    writeFileSync(join(this.runDir, BLOCKADES_FILE), canonicalJson({ origins: this.entries }));
  }
}

/** The origins of the site in the inventory of the run, or null when the run has none (yet). */
function originsOfSite(runDir: string): Set<string> | null {
  const path = join(runDir, "inventory.json");
  if (!existsSync(path)) return null;
  try {
    const origins = siteOrigins(JSON.parse(readFileSync(path, "utf8")) as OriginSource);
    return origins.length > 0 ? new Set(origins) : null;
  } catch {
    return null;
  }
}

let current: { blockade: Blockade; ofSite: (url: string) => boolean } | null = null;

/**
 * Give the commands of the sweep in this process the blockade of the run: they ask a blocked
 * origin nothing, and a 429 of an origin of the site ends the asking for the sessions as well.
 * The site is what a session counts as its scope: every origin of the run and every host the
 * inventory found a page on. Set once, by the command line; null takes it away.
 */
export function setRunBlockade(runDir: string | null): void {
  if (runDir === null) return void (current = null);
  const path = join(runDir, "inventory.json");
  const inventory = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as OriginSource & { pages?: { url: string }[] }) : null;
  const hosts = new Set([...(inventory ? siteOrigins(inventory) : []), ...(inventory?.pages ?? []).map((page) => page.url)].map((url) => new URL(url).hostname));
  current = { blockade: new Blockade(runDir), ofSite: (url) => originOf(url) !== null && hosts.has(new URL(url).hostname) };
}

export const runBlockade = (): typeof current => current;
