import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { noteTimelineWait } from "../lib/timeline.ts";
import { join } from "node:path";
import { canonicalJson } from "../lib/canonical.ts";
import { loginCookieHeader, loginForRun } from "../lib/login.ts";
import { siteOrigins, type OriginSource } from "../lib/origins.ts";
import { runSlowedBy429, slowRunAfter429, type SlowReason, type Slowable } from "../lib/pace.ts";
import type { ProbeBrowser } from "./probe.ts";

/** An origin the session process stopped asking anything, because the site said so or kept failing. */
export interface BlockadeEntry {
  origin: string;
  /**
   * `429`: the site answered "too many requests". `failures`: navigations to it failed again and again while other origins loaded.
   * `outage`: navigations to it failed again and again and nothing else of the site loaded meanwhile: the site, or the connection of this machine, is down.
   * `refused`: the site answered navigations with 401 or 403 after it had served pages: a firewall or bot filter refuses the run.
   * `login`: the login session of the run ran out. The site still answers, so no request is refused for it; the run waits for a person who logs in again.
   */
  reason: "429" | "failures" | "outage" | "refused" | "login";
  at: string;
  /** Until when requests are refused: the pause of this entry. Null for the rest of the run, which only a 429 on a navigation causes, and only after the pauses together are spent. */
  until: string | null;
  /** The address that gave the answer or failed last. */
  url: string;
  /** A refusal only: the status the site answered with last. */
  status?: number;
  /**
   * A refusal, or an outage the sweep noted: the address the one request after the pause asks whether the site allows again. An
   * address the origin served, or the page the person logged in on, never the refused address itself,
   * which can be forbidden for good, and for a run with a login is asked with its session. An outage has one too
   * when the sweep noted it: the addresses that failed there can be pages that never load.
   */
  probeUrl?: string;
  /** A refusal only, and only when it is true: the run works with a login, so the refusal can also be that session that ran out. */
  withLogin?: boolean;
  /** An outage or a refusal only: when the site answered again. Until then it refuses after its pause too, while one request asks whether the site is back. */
  back?: string;
  /**
   * An outage only, and only when it differs from `at`: when the site began to refuse. `at` is when the last of the
   * failed navigations returned, which under a long navigation timeout is minutes later. The chain of outages is
   * measured from this moment, so a slow page does not make an old link fall outside it (#793, review).
   */
  since?: string;
  /**
   * An outage or a refusal that ended only: how loep found the site back. `browser`: a navigation in a browser as a
   * session makes it, the probe after the pause or a page of a session or the sweep. `request`: one request outside
   * the browser, because the browser itself failed; a site that refuses only the browser looks back that way (#793).
   */
  backBy?: "browser" | "request";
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
 * Navigations on different addresses of one origin that may be refused with 401 or 403 before it counts as a blockade.
 * One 403 on one address can be a page that is honestly forbidden; two after the origin served pages is a firewall.
 */
export const MAX_REFUSED_NAVIGATIONS = 2;
/** Connections to an origin that served pages before which may be refused or reset before the run goes slower (#978). */
export const MAX_BROKEN_CONNECTIONS = 2;
/** How a browser says that the other side refused or reset the connection, as a firewall does with an address that asks too much. */
const CONNECTION_BROKEN = /CONNECTION_REFUSED|CONNECTION_RESET|NET_RESET|ECONNREFUSED|ECONNRESET/;
/** Statuses that say the server refused the visit rather than served a page: 401 (login) and 403 (a firewall or bot filter). */
export const REFUSAL_STATUSES = new Set([401, 403]);
/** A refusal page is short, as a firewall or CDN error page is; a full page of the site itself is longer than this. */
export const REFUSAL_PAGE_BYTES = 16_384;
/**
 * How often a refusal is paused before the origin is left alone for the rest of the run. A firewall that
 * keeps refusing is no site to wait for; the gate then reports what stayed unmeasured, and the run can end.
 */
export const MAX_REFUSAL_PAUSES = 4;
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
 * An outage that starts this soon after the one request said the site was back is the same outage, not a new
 * one: a site that answers one request and refuses the next page has not rested. The pause keeps growing over
 * such a chain, so the run stops restarting every five minutes on a site that only lets one request through (#793).
 */
export const RELAPSE_SECONDS = 600;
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
/** How long the probe after the pause of an outage or a refusal waits for an answer: the plain request, and the navigation in the browser. */
export const PROBE_SECONDS = 30;

/**
 * What the probe after a pause found: whether the site is back, and how that was found. A plain true or false is a
 * probe that does not say, as in a test.
 */
export type ProbeAnswer = boolean | { back: boolean; by: "browser" | "request" };

/**
 * Whether the site is back at this address. By default one navigation in a browser as a session makes it decides,
 * after one plain request found that the site answers at all (see `probeInBrowser`): a site that answers a plain
 * request but refuses the browser is not back (#793).
 */
export type Probe = (url: string) => Promise<ProbeAnswer>;

/**
 * Whether an answer is a refusal page rather than a page of the site: 401 or 403 with a short document, as a
 * firewall or CDN error page serves. A full page of the site, also when it answers 403, is no refusal page.
 * Null when the answer names no length: the body has to say then.
 */
export function refusalPage(status: number, headers: Record<string, string>): boolean | null {
  if (!REFUSAL_STATUSES.has(status)) return false;
  // A login challenge is the site asking for credentials, not a firewall that refuses the visitor.
  if (headers["www-authenticate"] !== undefined) return false;
  const type = headers["content-type"] ?? "";
  if (type !== "" && !/^(?:text\/html|text\/plain)\b/i.test(type)) return false;
  if (headers["content-length"] === undefined) return null;
  const length = Number(headers["content-length"]);
  return !Number.isFinite(length) || length <= REFUSAL_PAGE_BYTES;
}

/** When an entry stops refusing, in milliseconds; null when it refuses for the rest of the run. A failures entry of an older run without an end ends one pause after it was noted. */
export function endOf(entry: BlockadeEntry): number | null {
  if (entry.until !== null) return Date.parse(entry.until);
  return entry.reason === "failures" ? Date.parse(entry.at) + FAILURE_PAUSE_SECONDS * 1000 : null;
}

/** That an entry refuses for the rest of the run. A login that ran out has no end of its own either, but it refuses nothing and ends when a person logs in. */
export const isLasting = (entry: BlockadeEntry): boolean => entry.reason !== "login" && endOf(entry) === null;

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
      : entry.reason === "refused"
        ? `${MAX_REFUSED_NAVIGATIONS} navigaties naar ${entry.origin} op rij werden geweigerd${entry.status === undefined ? "" : ` met ${entry.status}`} (de laatste om ${timeOfDay(entry.at)}), terwijl de site daar eerder pagina's gaf${entry.withLogin ? "; de run werkt met een inlog, dus dit kan ook een inlogsessie zijn die verlopen is" : ""}`
        : `${MAX_FAILED_NAVIGATIONS} navigaties naar ${entry.origin} op rij mislukten (de laatste om ${timeOfDay(entry.at)}) terwijl andere adressen wel laadden`;

/** What an agent does during an outage: it is no point "niet bereikbaar", and the task comes back. */
export const OUTAGE_STOP_NL = 'Dit is geen "niet bereikbaar" en geen bevinding: meet niet verder, schrijf geen oordeel, stop je sessie en antwoord alleen met "storing van de site". De opdracht komt terug als de site weer antwoordt';

/** What an agent does when the login session of the run ran out: nothing was measured, and the task comes back after a new login. */
export const LOGIN_STOP_NL = 'Dit is geen "niet bereikbaar" en geen bevinding: meet niet verder, schrijf geen oordeel en geen open punt, stop je sessie en antwoord alleen met "de inlogsessie is verlopen". De opdracht komt terug als een mens opnieuw heeft ingelogd';

/** Why a request to a blocked origin is refused, and what the agent writes about what it could not measure. */
export function refusalNl(entry: BlockadeEntry): string {
  if (entry.reason === "login") return `de inlogsessie voor ${entry.origin} is verlopen. ${LOGIN_STOP_NL}`;
  const why = whyNl(entry);
  const end = endOf(entry);
  if (entry.reason === "outage" && end !== null && end <= Date.now()) return `${why}. De pauze is om: loep kijkt nu met één bezoek in de browser of de site terug is. Wacht een minuut en doe dit dan opnieuw`;
  if (entry.reason === "outage") return `${why}. Loep vraagt de site niets tot ${new Date(end!).toTimeString().slice(0, 8)} en kijkt dan met één bezoek in de browser of ze terug is. ${OUTAGE_STOP_NL}`;
  if (entry.reason === "refused" && end !== null && end <= Date.now()) return `${why}. De pauze is om: loep kijkt nu met één bezoek in de browser of de site terug is. Wacht een minuut en doe dit dan opnieuw`;
  if (entry.reason === "refused" && end !== null) return `${why}. De site weigert deze run: loep vraagt de site niets tot ${new Date(end).toTimeString().slice(0, 8)} en kijkt dan met één bezoek in de browser of ze terug is. Stop je sessie en antwoord alleen met "de site weigert deze run"${entry.withLogin ? "; laat een mens zo nodig opnieuw inloggen met loep audit login" : ""}`;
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

/**
 * The site as a whole gives no answer or refuses the run, and will be asked again after a pause: no page can be
 * measured until then. A command of the sweep stops on it instead of failing page after page; `whenSiteAnswers`
 * waits and runs the command again (#978).
 */
export class SiteUnavailable extends OriginBlocked {
  readonly entry: BlockadeEntry;
  constructor(url: string, entry: BlockadeEntry) {
    super(url, entry);
    this.name = "SiteUnavailable";
    this.entry = entry;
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
  entry.reason === "refused"
    ? `de site weigert deze run: ${entry.origin} antwoordde op ${entry.at.slice(0, 10)} om ${timeOfDay(entry.at)} op ${MAX_REFUSED_NAVIGATIONS} navigaties op rij met ${entry.status ?? "401 of 403"} (een firewall of botfilter), nadat de site daar eerder pagina's gaf${entry.withLogin ? ". De run werkt met een inlog, dus dit kan ook een inlogsessie zijn die verlopen is; laat een mens opnieuw inloggen met loep audit login" : ""}. Daarna is daar niets meer gevraagd; wat daarna nog gemeten moest worden, is niet gemeten.`
    : `${entry.origin} heeft verzoeken van het onderzoek geweigerd: ${entry.reason === "429" ? `de site antwoordde met 429 (te veel verzoeken)${pausedBeforeNl(entry)}` : `${MAX_FAILED_NAVIGATIONS} navigaties op rij mislukten terwijl andere adressen wel laadden`} op ${entry.at.slice(0, 10)} om ${timeOfDay(entry.at)}. Daarna is daar niets meer gevraagd; wat daarna nog gemeten moest worden, is niet gemeten.`;

/**
 * The newest entry of each origin. A later entry means loep asked the origin again and got an answer, so an
 * older lasting refusal no longer says the origin is given up: from then on the newest entry decides (#585).
 */
export function newestPerOrigin(entries: readonly BlockadeEntry[]): Set<BlockadeEntry> {
  const latest = new Map<string, BlockadeEntry>();
  for (const entry of entries) {
    // A login that ran out says nothing about whether the site refuses the run.
    if (entry.reason === "login") continue;
    const known = latest.get(entry.origin);
    if (!known || entry.at > known.at) latest.set(entry.origin, entry);
  }
  return new Set(latest.values());
}

/**
 * How the site was found back, for a reader of the report: in the browser, or only by a request outside it, which
 * says less, since a site can let such a request through and refuse the browser (#793). Nothing for an older run.
 */
const backByNl = (entry: BlockadeEntry): string =>
  entry.backBy === "browser" ? ", bij een bezoek in de browser" : entry.backBy === "request" ? ", maar dat bleek alleen uit een verzoek buiten de browser" : "";

/** One line per origin for the limitations of the evaluation: that the site stopped answering, and from when. */
export function blockadesNl(runDir: string): string[] {
  const lasting = new Map<string, BlockadeEntry>();
  const paused = new Map<string, number>();
  const failing = new Map<string, number>();
  const down = new Map<string, BlockadeEntry[]>();
  const refused = new Map<string, BlockadeEntry[]>();
  const entries = readBlockades(runDir);
  const newest = newestPerOrigin(entries);
  for (const entry of entries) {
    // A login that ran out is no limitation of its own: the run waited for a new one, and what stayed open stands with its criterion.
    if (entry.reason === "login") continue;
    // A lasting refusal that the site allowed again after a new login, or that a newer refusal superseded, is no lasting
    // one: it falls in with the refusals below.
    if (isLasting(entry) && !entry.back && (entry.reason !== "refused" || newest.has(entry))) lasting.set(entry.origin, lasting.get(entry.origin) ?? entry);
    else if (entry.reason === "failures") failing.set(entry.origin, (failing.get(entry.origin) ?? 0) + 1);
    else if (entry.reason === "outage") down.set(entry.origin, [...(down.get(entry.origin) ?? []), entry]);
    else if (entry.reason === "refused") refused.set(entry.origin, [...(refused.get(entry.origin) ?? []), entry]);
    else paused.set(entry.origin, (paused.get(entry.origin) ?? 0) + 1);
  }
  const times = (count: number): string => (count === 1 ? "één keer" : `${count} keer`);
  return [
    ...[...lasting.values()].map(refusedRunNl),
    ...[...paused.entries()].filter(([origin]) => !lasting.has(origin)).map(([origin, count]) => `${origin} antwoordde ${times(count)} met 429 (te veel verzoeken); het onderzoek wachtte dan een pauze af en vroeg het daarna opnieuw. Wat in die tijd niet kon worden gemeten, staat bij het criterium als niet bereikbaar.`),
    ...[...failing.entries()].filter(([origin]) => !lasting.has(origin)).map(([origin, count]) => `${origin} antwoordde ${times(count)} niet op ${MAX_FAILED_NAVIGATIONS} navigaties op rij; het onderzoek vroeg daar dan een tijd niets en ging daarna verder. Wat in die tijd niet kon worden gemeten, staat bij het criterium als niet bereikbaar.`),
    ...[...down.entries()].filter(([origin]) => !lasting.has(origin)).map(([origin, entries]) => {
      const back = entries.filter((entry) => entry.back).at(-1);
      return `${origin} had een storing: de site antwoordde niet vanaf ${entries[0]!.at.slice(0, 10)} om ${timeOfDay(entries[0]!.at)}, en het onderzoek wachtte ${times(entries.length)} een pauze af${back ? `; de site antwoordde weer om ${timeOfDay(back.back!)}${backByNl(back)}` : ""}. In die tijd is daar niets gevraagd.`;
    }),
    ...[...refused.entries()].filter(([origin]) => !lasting.has(origin)).map(([origin, entries]) => {
      const back = entries.filter((entry) => entry.back).at(-1);
      const statuses = [...new Set(entries.map((entry) => entry.status).filter((status): status is number => status !== undefined))];
      const withWhat = statuses.length > 0 ? ` met ${statuses.join(" en ")}` : "";
      return `${origin} weigerde ${times(entries.length)} de verzoeken van het onderzoek${withWhat} (een firewall of botfilter)${back ? `; de site liet ze om ${timeOfDay(back.back!)} weer toe${backByNl(back)}` : ""}. Wat in die tijd niet kon worden gemeten, staat bij het criterium als niet bereikbaar.`;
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
  return `storing van de site: ${down.map((entry) => entry.origin).join(", ")} antwoordt sinds ${since.slice(0, 10)} ${timeOfDay(since)} niet (geen antwoord of geen verbinding). loep vraagt de site niets tot ${new Date(until).toTimeString().slice(0, 8)} en kijkt dan met één bezoek in de browser of ze terug is. Start geen agents en draai pending na die tijd opnieuw`;
}

/**
 * What `pending` says while the site refuses the run and loep still waits for it: 401 or 403 on
 * navigations after it served pages, and one request after the pause has not yet found it allows
 * again. No agent starts until then. A refusal of an embedded window of another party is no refusal
 * of the run: only origins of the site count, as for an outage. Null when the site allows the run, as
 * far as the run knows, and for an origin loep gave up on: `siteGivenUpNl` says that.
 */
export async function siteRefusalNl(runDir: string, probe?: Probe): Promise<string | null> {
  if (!existsSync(join(runDir, BLOCKADES_FILE))) return null;
  const blockade = new Blockade(runDir, Date.now, undefined, probe);
  const refusing = (await blockade.refusals()).filter((entry) => endOf(entry) !== null);
  if (refusing.length === 0) return null;
  const since = refusing.map((entry) => entry.at).sort()[0]!;
  const origins = [...new Set(refusing.map((entry) => entry.origin))].join(", ");
  const statuses = [...new Set(refusing.map((entry) => entry.status).filter((status): status is number => status !== undefined))];
  const withWhat = `de verzoeken van het onderzoek met ${statuses.length > 0 ? statuses.join(" en ") : "401 of 403"} (een firewall of botfilter)`;
  const loginNl = refusing.some((entry) => entry.withLogin) ? " Dit kan ook een inlogsessie zijn die verlopen is: laat een mens dan opnieuw inloggen met loep audit login en draai pending daarna opnieuw." : "";
  const until = Math.max(...refusing.map((entry) => endOf(entry)!));
  return `de site weigert deze run: ${origins} weigert sinds ${since.slice(0, 10)} ${timeOfDay(since)} ${withWhat}. loep vraagt de site niets tot ${new Date(until).toTimeString().slice(0, 8)} en kijkt dan met één bezoek in de browser of ze terug is. Start geen agents en draai pending na die tijd opnieuw${loginNl}`;
}

/** The origins of the site whose last refusal is a lasting one, the entry that gave the origin up. */
export function lastingRefusals(runDir: string): BlockadeEntry[] {
  const own = originsOfSite(runDir);
  const latest = new Map<string, BlockadeEntry>();
  for (const entry of readBlockades(runDir)) {
    if (entry.reason !== "refused" || (own !== null && !own.has(entry.origin))) continue;
    const known = latest.get(entry.origin);
    if (!known || entry.at > known.at) latest.set(entry.origin, entry);
  }
  // A pause after the lasting entry, or an answer after a new login, says the origin is not given up (yet).
  return [...latest.values()].filter((entry) => isLasting(entry) && !entry.back);
}

/**
 * What `pending` says when loep gave up on an origin that keeps refusing after every pause: the run
 * cannot go on there, so waiting for the site again makes no sense. The workflow ends and the gate
 * and the report say what stayed unmeasured. Null while the site allows the run or is still on a
 * pause: `siteRefusalNl` says that.
 */
export function siteGivenUpNl(runDir: string): string | null {
  const given = lastingRefusals(runDir);
  if (given.length === 0) return null;
  const since = given.map((entry) => entry.at).sort()[0]!;
  const origins = given.map((entry) => entry.origin).join(", ");
  const statuses = [...new Set(given.map((entry) => entry.status).filter((status): status is number => status !== undefined))];
  const withWhat = `de verzoeken van het onderzoek met ${statuses.length > 0 ? statuses.join(" en ") : "401 of 403"} (een firewall of botfilter)`;
  const loginNl = given.some((entry) => entry.withLogin) ? " Dit kan ook een inlogsessie zijn die verlopen is: laat een mens dan opnieuw inloggen met loep audit login en draai pending daarna opnieuw." : "";
  return `de site weigert deze run: ${origins} weigert sinds ${since.slice(0, 10)} ${timeOfDay(since)} ${withWhat}. loep heeft na ${MAX_REFUSAL_PAUSES} pauzes opgegeven: wat daarna nog gemeten moest worden, is niet gemeten, en de run kan hier niet verder${loginNl}`;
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

/** Whether the login session of a run holds now: true or false, or null when the site gave no answer that says so. */
export type LoginCheck = (runDir: string) => Promise<boolean | null>;

/**
 * What `pending` says while the login session of the run ran out: no agent starts until a person logged
 * in again. The entry alone is not enough: the page the person pointed at is opened once more with the
 * session the run has now, so a new login, or a site that sent the browser to its login screen by
 * mistake, ends the pause. loep never logs in itself. Null for a run without a login and while the session holds.
 */
export async function loginExpiredNl(runDir: string, holds?: LoginCheck): Promise<string | null> {
  if (!existsSync(join(runDir, BLOCKADES_FILE))) return null;
  const expired = await new Blockade(runDir).expiredLogin(holds);
  if (!expired) return null;
  return `de inlogsessie is verlopen: ${expired.origin} toont sinds ${expired.at.slice(0, 10)} ${timeOfDay(expired.at)} het inlogscherm in plaats van de pagina's achter de inlog. Wat al gemeten en beoordeeld is, blijft staan. Start geen agents. Laat een mens opnieuw inloggen met loep audit login --run ${runDir} en draai pending daarna opnieuw. Komt deze melding direct na een nieuwe inlog terug, log dan niet nog eens in: loep kan de bewaarde sessie op deze site niet gebruiken`;
}

/**
 * The stretches in which the site did not answer: each outage of an origin of the site, from when loep
 * noticed it until the site answered again, or else until the end of its pause, which it lasted at least.
 * The time for the exploration leaves them out (#903).
 */
export function siteOutages(runDir: string): { from: string; to: string }[] {
  if (!existsSync(join(runDir, BLOCKADES_FILE))) return [];
  const own = originsOfSite(runDir);
  return readBlockades(runDir).flatMap((entry) => {
    const to = entry.back ?? entry.until;
    return entry.reason === "outage" && to !== null && (own === null || own.has(entry.origin)) ? [{ from: entry.at, to }] : [];
  });
}

/**
 * The origins of the site that the session process stops asking anything: after a 429 (for a pause,
 * or for the rest of the run when the pauses are spent), for a pause after navigations to one origin
 * failed again and again while another origin loaded, during an outage: navigations failed again
 * and again and nothing else loaded, and after a firewall refused navigations with 401 or 403: the
 * site refuses the run. An outage and a refusal pause longer each time, and after each pause one
 * request asks whether the site is back; until it answers, everything stays refused.
 * Shared by every session of the process, and kept in the run, so a new process goes on refusing.
 */
export class Blockade {
  private readonly runDir: string;
  private readonly now: () => number;
  private readonly probe: Probe;
  private readonly refusalProbe: Probe;
  private readonly entries: BlockadeEntry[] = [];
  private readonly failures = new Map<string, { count: number; since: number; urls: Set<string> }>();
  /** The addresses that made an outage the site came back from: pages that never load, which say nothing about the next outage (see `failed`). */
  private readonly deadUrls = new Set<string>();
  /** The addresses that answered in this process: each failure of one counts, also on the same address, for it is no page that never loads. */
  private readonly reachedUrls = new Set<string>();
  /** The addresses of the streak that became the outage that holds now, per origin. */
  private readonly outageUrls = new Map<string, Set<string>>();
  /** How often a connection to each origin was refused or reset after it had served pages. */
  private readonly brokenConnections = new Map<string, number>();
  /** When each origin last loaded a navigation. */
  private readonly loadedOrigins = new Map<string, number>();
  /** The address each origin last served: what the one request after the pause of a refusal asks. */
  private readonly servedUrls = new Map<string, string>();
  /** The addresses of each origin that were refused since it last loaded a page: two different ones are a blockade. */
  private readonly refusedUrls = new Map<string, Set<string>>();
  /** The one request per origin that asks whether the site is back after the pause of an outage or a refusal. */
  private readonly probing = new Map<string, Promise<void>>();
  /** What spaces the navigations of this process, so that a 429 can make it go slower (#749). */
  private readonly slowables = new Set<Slowable>();
  /** The slower pace already told to them, so the same one is not told twice. */
  private announcedPace = 0;
  /** When the file in the run last changed, as this process read it. */
  private seen = -1;
  /** The origins of the site, from the inventory; null without one. An embedded frame of another party can fail, but that is no outage of the site. */
  private readonly ownOrigins: Set<string> | null;

  /**
   * `probe` asks after an outage, `refusalProbe` after a refusal; both default to one visit in a browser. `where`
   * gives that visit the browser and the scope of a session process; without it the visit starts a browser of its own.
   */
  constructor(runDir: string, now: () => number = Date.now, probe?: Probe, refusalProbe?: Probe, where: ProbeBrowser = {}) {
    this.runDir = runDir;
    this.now = now;
    const inBrowser: Probe = async (url) => (await import("./probe.ts")).probeInBrowser(runDir, url, where);
    this.probe = probe ?? inBrowser;
    this.refusalProbe = refusalProbe ?? inBrowser;
    this.ownOrigins = originsOfSite(runDir);
    this.inventoryPages();
    this.sync();
  }

  /**
   * The origins that served a page before this process started: what the inventory of the run saw. So a
   * firewall is recognised also by a process that began after it started refusing. Their time is 0 and
   * not now: such a page did not load in this process while another origin was failing.
   */
  private inventoryPages(): void {
    const path = join(this.runDir, "inventory.json");
    if (!existsSync(path)) return;
    try {
      const inventory = JSON.parse(readFileSync(path, "utf8")) as { pages?: { url: string; status: number | null }[] };
      for (const page of inventory.pages ?? []) {
        if (page.status === null || page.status < 200 || page.status >= 400) continue;
        const origin = originOf(page.url);
        if (origin && !this.loadedOrigins.has(origin)) {
          this.loadedOrigins.set(origin, 0);
          this.servedUrls.set(origin, page.url);
        }
      }
    } catch {
      // A run without a readable inventory has no earlier pages; the process still learns from what it loads.
    }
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
      else if (entry.back && !own.back) {
        own.back = entry.back;
        if (entry.backBy) own.backBy = entry.backBy;
      }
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
    return this.pausesOf(origin, "outage");
  }

  /** The refusal entries of an origin since it last allowed the run again, oldest first. */
  private refusalOf(origin: string): BlockadeEntry[] {
    return this.pausesOf(origin, "refused");
  }

  /** The entries of one kind for an origin since it last answered again, oldest first. */
  private pausesOf(origin: string, reason: "outage" | "refused"): BlockadeEntry[] {
    const pauses = this.entries.filter((entry) => entry.origin === origin && entry.reason === reason).sort((a, b) => a.at.localeCompare(b.at));
    return pauses.slice(pauses.findLastIndex((entry) => entry.back) + 1);
  }

  /** The entry that refuses a request to this address now, or null. After the pause of an outage or a refusal this starts the one request that asks whether the site is back. */
  refuses(url: string): BlockadeEntry | null {
    const origin = originOf(url);
    if (!origin) return null;
    this.sync();
    const now = this.now();
    const active = this.entries.filter((entry) => {
      const end = endOf(entry);
      // After a login that ran out the site still answers, and its public pages can be measured: nothing is refused for it.
      return entry.reason !== "login" && entry.origin === origin && !entry.back && (end === null || end > now);
    });
    // `pending` names a refusal before an outage; the reason a caller hears says the same.
    const refusing = active.find((entry) => entry.reason === "refused") ?? active[0];
    if (refusing) {
      // A person logged in again after this refusal: ask the site at once whether the session speaks
      // again, instead of waiting out a pause the new session may have made pointless.
      if (refusing.reason === "refused" && this.reloggedSince(refusing)) void this.refusals();
      return refusing;
    }
    const outage = this.outageOf(origin).at(-1);
    if (outage) {
      void this.probeOnce(outage);
      return outage;
    }
    const refusal = this.refusalOf(origin).at(-1);
    if (!refusal) return null;
    void this.probeOnce(refusal);
    return refusal;
  }

  /** Ask once whether the site is back after the pause of this outage or refusal: an answer ends it, none pauses it again, longer. */
  private probeOnce(pause: BlockadeEntry): Promise<void> {
    const running = this.probing.get(pause.origin);
    if (running) return running;
    const asks = pause.reason === "refused" ? this.refusalProbe : this.probe;
    // A refusal is asked of an address the site served, or of the page the person logged in on, not of the refused address itself.
    const asked = asks(pause.probeUrl ?? pause.url)
      .catch(() => false) // empty: a question that fails got no answer, and that pauses the site again
      .then((answer) => {
        this.sync();
        // Another process asked meanwhile and noted what it got.
        const latest = (pause.reason === "refused" ? this.refusalOf(pause.origin) : this.outageOf(pause.origin)).at(-1);
        if (latest !== pause) return;
        const back = typeof answer === "boolean" ? answer : answer.back;
        if (back) this.answered(pause, typeof answer === "boolean" ? undefined : answer.by);
        else if (pause.reason === "refused") this.noteRefusal(pause.origin, pause.url, pause.status);
        // The next question goes to the same page: the one that failed may be a page that never loads.
        else this.noteOutage(pause.origin, pause.url, undefined, pause.probeUrl);
      })
      // A run that is gone has nothing to note.
      .catch(() => undefined)
      .finally(() => this.probing.delete(pause.origin));
    this.probing.set(pause.origin, asked);
    return asked;
  }

  private answered(pause: BlockadeEntry, by?: "browser" | "request"): void {
    pause.back = new Date(this.now()).toISOString();
    if (by) pause.backBy = by;
    for (const url of this.outageUrls.get(pause.origin) ?? []) if (!this.reachedUrls.has(url)) this.deadUrls.add(url);
    this.outageUrls.delete(pause.origin);
    this.write();
  }

  /**
   * `since` is when the site started refusing, not when the last of the failed navigations returned: a note comes
   * after several navigations, each of which may take the whole navigation timeout, and a site that started at nine
   * minutes is then noted at eleven and would count as new.
   */
  private noteOutage(origin: string, url: string, since?: number, probeUrl?: string): void {
    const seconds = Math.min(FAILURE_PAUSE_SECONDS * 2 ** this.outageChain(origin, since ?? this.now()), LONGEST_FAILURE_PAUSE_SECONDS);
    const now = this.now();
    // `at` stays the moment of the note, which the texts and the order of the entries use; the start of the refusal
    // gets its own field, so a later chain still measures from when the site began to fail and not from when the note came.
    const began = since !== undefined && since < now ? { since: new Date(since).toISOString() } : {};
    this.note({ origin, reason: "outage", at: new Date(now).toISOString(), until: new Date(now + seconds * 1000).toISOString(), url: url.slice(0, 300), ...(probeUrl ? { probeUrl } : {}), ...began });
  }

  /**
   * How many outages of this origin lie in the chain that the one noted at `at` continues. An outage the site never
   * answered always belongs to it: the next one is the failed request after its pause, however late that request came,
   * as `pending` may ask only long after the pause ended. One the site answered belongs to it when the next began within
   * RELAPSE_SECONDS of that answer. An answer therefore does not start the count over, and neither does a chain that
   * finally stays down. A site that was back for longer than RELAPSE_SECONDS starts short again.
   */
  private outageChain(origin: string, at: number): number {
    const outages = this.entries.filter((entry) => entry.origin === origin && entry.reason === "outage").sort((a, b) => a.at.localeCompare(b.at));
    let count = 0;
    let later = at;
    for (let index = outages.length - 1; index >= 0; index--) {
      const entry = outages[index]!;
      if (entry.back) {
        // Another process may have answered this origin after this process saw its first failure: the streak then
        // began before the answer, and the site fell over right after it, which is a relapse and not a new outage.
        const gap = Math.max(0, later - Date.parse(entry.back));
        if (!(gap < RELAPSE_SECONDS * 1000)) break;
      }
      count++;
      later = Date.parse(entry.since ?? entry.at);
    }
    return count;
  }

  /** The address the one request after the pause of a refusal asks: the page the person logged in on, or the last page the origin served. */
  private probeUrlFor(origin: string): string {
    const login = loginForRun(this.runDir);
    if (login && originOf(login.landingUrl) === origin) return login.landingUrl;
    return this.servedUrls.get(origin) ?? `${origin}/`;
  }

  /** Whether a refusal of this origin can also be the session of the run that ran out: the run works with a login on it. */
  private withLoginFor(origin: string): boolean {
    const login = loginForRun(this.runDir);
    return login !== null && originOf(login.landingUrl) === origin;
  }

  /** When the person last logged in for this run, in milliseconds; 0 for a run without a login. */
  private loggedInAt(): number {
    const login = loginForRun(this.runDir);
    return login ? Date.parse(login.loggedInAt) : 0;
  }

  /** Whether the login reaches this origin, by its landing page or by a cookie that covers it. A login on another origin says nothing about this one (#585, review). */
  private loginCovers(origin: string): boolean {
    return this.withLoginFor(origin) || loginCookieHeader(this.probeUrlFor(origin)) !== null;
  }

  /**
   * Whether a person logged in again after this refusal. That session may speak where the old one did
   * not, so the refusal is asked about at once, also one loep had given up on. It also starts the count
   * of pauses anew: a refusal of an expired session is no episode of a firewall. A login that does not
   * reach this origin says nothing about it, so it changes neither.
   */
  private reloggedSince(entry: BlockadeEntry): boolean {
    return this.loginCovers(entry.origin) && Date.parse(entry.at) < this.loggedInAt();
  }

  /** The login that ran out and that nothing ended yet, or null. */
  private openLogin(): BlockadeEntry | null {
    const latest = this.entries.filter((entry) => entry.reason === "login").sort((a, b) => a.at.localeCompare(b.at)).at(-1);
    return latest && !latest.back ? latest : null;
  }

  /**
   * The login session of the run ran out: the page the person pointed at when logging in fell back to the
   * login screen. Noted once, until a person logs in again. Returns the entry that holds, or null for a run without a login.
   */
  loginExpired(): BlockadeEntry | null {
    const login = loginForRun(this.runDir);
    if (!login) return null;
    this.sync();
    const open = this.openLogin();
    if (open && Date.parse(open.at) >= Date.parse(login.loggedInAt)) return open;
    // A person logged in since, and that session ran out as well.
    if (open) open.back = login.loggedInAt;
    this.note({ origin: login.origin, reason: "login", at: new Date(this.now()).toISOString(), until: null, url: login.landingUrl.slice(0, 300) });
    return this.openLogin();
  }

  /** The login that ran out, after one look whether the session the run has now holds; null when it does, or when none ran out. */
  async expiredLogin(holds: LoginCheck = async (runDir) => (await import("./probe.ts")).loginHolds(runDir)): Promise<BlockadeEntry | null> {
    this.sync();
    const open = this.openLogin();
    if (!open) return null;
    const answer = await holds(this.runDir).catch(() => null); // empty: null is no answer, handled apart below
    this.sync();
    if (answer === true) {
      // Read again: another process may have written while the page was opening.
      const now = this.openLogin();
      if (now) this.answered(now);
      return null;
    }
    // The site gave no answer: a login from after the entry gets the benefit of the doubt, and an outage is for the sessions to notice.
    if (answer === null) return Date.parse(open.at) < this.loggedInAt() ? null : open;
    return this.loginExpired();
  }

  private noteRefusal(origin: string, url: string, status: number | undefined): void {
    // The count runs over the refusals since the last login, for an origin that login reaches; otherwise over all of them.
    const sinceLogin = this.loginCovers(origin) ? this.loggedInAt() : 0;
    const before = this.entries.filter((entry) => entry.origin === origin && entry.reason === "refused" && Date.parse(entry.at) >= sinceLogin).length;
    const now = this.now();
    // A firewall asked for less traffic in its own way. With a login it can as well be the session that ran out, which says nothing about the pace.
    if (!this.withLoginFor(origin)) this.slow(origin, now, "refused");
    const common = { origin, reason: "refused" as const, at: new Date(now).toISOString(), url: url.slice(0, 300), probeUrl: this.probeUrlFor(origin), ...(status === undefined ? {} : { status }), ...(this.withLoginFor(origin) ? { withLogin: true } : {}) };
    // A firewall that keeps refusing is no site to wait for: after these pauses the origin is left alone, and the gate reports what stayed unmeasured.
    if (before >= MAX_REFUSAL_PAUSES) return void this.note({ ...common, until: null });
    const seconds = Math.min(FAILURE_PAUSE_SECONDS * 2 ** this.refusalOf(origin).length, LONGEST_FAILURE_PAUSE_SECONDS);
    this.note({ ...common, until: new Date(now + seconds * 1000).toISOString() });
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

  /** The origins of the site that refuse the run now, after one request for each whose pause is over: what `pending` says, so no agent starts while the site refuses. */
  async refusals(): Promise<BlockadeEntry[]> {
    this.sync();
    const refusing: BlockadeEntry[] = [];
    for (const origin of new Set(this.entries.filter((entry) => entry.reason === "refused" && this.ofSite(entry.origin)).map((entry) => entry.origin))) {
      let refusal = this.refusalOf(origin).at(-1);
      const end = refusal ? endOf(refusal) : null;
      // A refusal that is over is asked about once; so is one from before a new login, also when loep gave up on it.
      if (refusal && (this.reloggedSince(refusal) || (end !== null && end <= this.now()))) {
        await this.probeOnce(refusal);
        refusal = this.refusalOf(origin).at(-1);
      }
      if (refusal) refusing.push(refusal);
    }
    return refusing;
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
      // A site that refuses the run is not waited out here: the workflow waits as a whole, and an agent hears at once that it is refused.
      if (entry.reason === "refused") return entry;
      const end = endOf(entry);
      const left = stopAt - this.now();
      if (end === null || end - this.now() > longestSeconds * 1000 || left <= 0) return entry;
      const probe = this.probing.get(entry.origin);
      if (probe) {
        // The pause of an outage is over and its one question is on its way. Wait for that answer instead of asking
        // again every millisecond; the deadline still bounds how long the caller waits.
        const waited = Date.now();
        await (Number.isFinite(left) ? Promise.race([probe, new Promise<void>((resolve) => setTimeout(resolve, left))]) : probe);
        noteTimelineWait("blockade", Date.now() - waited);
        continue;
      }
      const wait = Math.min(Math.max(0, end - this.now()), left);
      noteTimelineWait("blockade", Math.max(1, wait));
      await new Promise<void>((resolve) => setTimeout(resolve, Math.max(1, wait)));
    }
    return null;
  }

  /**
   * Whether this entry holds up the whole sweep for a while: the site is down or refuses the run, or asked for a pause
   * longer than a page waits. Not when another origin of the site loaded since: then a part of the site is gone, and
   * the pages of the rest can be measured.
   */
  private holdsRun(entry: BlockadeEntry): boolean {
    const end = endOf(entry);
    if (end === null || !this.ofSite(entry.origin)) return false;
    const began = Date.parse(entry.since ?? entry.at);
    if ([...this.loadedOrigins].some(([origin, at]) => origin !== entry.origin && this.ofSite(origin) && at >= began)) return false;
    return entry.reason === "outage" || entry.reason === "refused" || (entry.reason === "429" && end - this.now() > LONGEST_RETRY_AFTER_SECONDS * 1000);
  }

  /** The entry that holds up the whole sweep now, or null; asks nothing of the site. */
  heldUp(): BlockadeEntry | null {
    this.sync();
    for (const origin of new Set(this.entries.map((entry) => entry.origin))) {
      const entry = this.refuses(`${origin}/`);
      if (entry && this.holdsRun(entry)) return entry;
    }
    return null;
  }

  /**
   * What a command of the sweep waits before it asks for a page or a file: a short pause is waited out here. Throws
   * `SiteUnavailable` when the site as a whole is down or refuses the run, so the time of a page is not spent on
   * waiting (#978). The entry that refuses this address for longer, or null when it may be asked.
   */
  async pauseInSweep(url: string): Promise<BlockadeEntry | null> {
    for (let entry = this.refuses(url); entry; entry = this.refuses(url)) {
      if (this.holdsRun(entry)) throw new SiteUnavailable(url, entry);
      if (entry.reason === "refused") return entry;
      const probe = this.probing.get(entry.origin);
      if (probe) {
        await probe;
        continue;
      }
      const end = endOf(entry);
      const wait = end === null ? Number.POSITIVE_INFINITY : end - this.now();
      if (wait > LONGEST_RETRY_AFTER_SECONDS * 1000) return entry;
      if (wait > SHORT_RETRY_AFTER_SECONDS * 1000) process.stderr.write(`wacht tot ${timeOfDay(new Date(end!).toISOString())}: ${whyNl(entry)}\n`);
      noteTimelineWait("blockade", Math.max(1, wait));
      await new Promise<void>((resolve) => setTimeout(resolve, Math.max(1, wait)));
    }
    return null;
  }

  /**
   * The entry that holds up the sweep, after one visit for each pause that is over; null when the site may be asked.
   * With more origins than the one that is down, one visit to another origin of the site tells whether the site is down or only that part.
   */
  async sweepWaits(): Promise<BlockadeEntry | null> {
    await this.outages();
    await this.refusals();
    const entry = this.heldUp();
    if (!entry) return null;
    const other = [...this.servedUrls].find(([origin]) => origin !== entry.origin && this.ofSite(origin) && !this.refuses(`${origin}/`));
    if (!other) return entry;
    const answer = await this.probe(other[1]).catch(() => false); // empty: a probe that fails is an origin that did not answer
    if (typeof answer === "boolean" ? answer : answer.back) this.loadedOrigins.set(other[0], this.now());
    return this.heldUp();
  }

  /** Whether this origin answered 429 in this run, to this process or to another. */
  hadTooMany(origin: string): boolean {
    this.sync();
    return this.entries.some((entry) => entry.origin === origin && entry.reason === "429");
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
  private slow(origin: string, now: number, reason: SlowReason = "429"): void {
    if (!this.ofSite(origin)) return;
    const pace = slowRunAfter429(this.runDir, origin, now, reason);
    if (pace !== null) this.tellPace(pace);
  }

  /**
   * A navigation to this address was refused with 401 or 403. One refusal on one address is no blockade:
   * a page can be honestly forbidden. An origin that served pages before and then refuses two different
   * addresses with a short refusal page is a firewall or bot filter that refuses the run: it is paused,
   * and one request asks after the pause whether it allows again.
   */
  refusedNavigation(url: string, status: number, headers: Record<string, string>, bodyBytes?: () => Promise<number | null>): void {
    const origin = originOf(url);
    if (!origin || !this.ofSite(origin) || this.refuses(url)) return;
    const page = refusalPage(status, headers);
    if (page === false) return;
    if (page === true) return this.refuseAddress(origin, url, status);
    // The answer names no length: only a short document is a refusal page, so the body has to say.
    if (!bodyBytes) return;
    void bodyBytes()
      .catch(() => null) // empty: of an unknown length, so it does not count as a refusal page
      .then((bytes) => {
        if (bytes !== null && bytes <= REFUSAL_PAGE_BYTES && !this.refuses(url)) this.refuseAddress(origin, url, status);
      });
  }

  /** A refused address counts toward a blockade only after the origin served a page in this process or before it. */
  private refuseAddress(origin: string, url: string, status: number): void {
    // An origin that never served a page of the site is not refusing the run: it may ask for a login, or forbid one address.
    if (!this.loadedOrigins.has(origin)) return;
    const refused = this.refusedUrls.get(origin) ?? new Set<string>();
    refused.add(url);
    this.refusedUrls.set(origin, refused);
    if (refused.size < MAX_REFUSED_NAVIGATIONS) return;
    this.refusedUrls.delete(origin);
    this.noteRefusal(origin, url, status);
  }

  /** The site answered at this address, with a page or a file: the failures before it were no outage, and the address is no dead one. */
  reached(url: string): void {
    const origin = originOf(url);
    if (!origin) return;
    this.loadedOrigins.set(origin, this.now());
    this.failures.delete(origin);
    this.deadUrls.delete(url);
    this.reachedUrls.add(url);
  }

  /** A navigation to this address loaded. */
  loaded(url: string): void {
    const origin = originOf(url);
    if (!origin) return;
    this.reached(url);
    this.servedUrls.set(origin, url);
    this.refusedUrls.delete(origin);
    this.sync();
    // A page that loads is a navigation in a browser, of a session or of the sweep.
    const outage = this.outageOf(origin).at(-1);
    if (outage) this.answered(outage, "browser");
    const refusal = this.refusalOf(origin).at(-1);
    if (refusal) this.answered(refusal, "browser");
  }

  /**
   * A navigation to this address did not load: the connection failed or no answer came. The sweep counts each
   * address that never answered once (`distinct`): it tries a page twice, and one or two pages that never load are no outage. The
   * addresses of an outage the site came back from do not count again there, or a few dead pages would stop the
   * sweep time after time. `error` is what the browser said.
   */
  failed(url: string, { distinct = false, error = "" }: { distinct?: boolean; error?: string } = {}): void {
    const origin = originOf(url);
    if (!origin || this.refuses(url)) return;
    if (CONNECTION_BROKEN.test(error) && this.loadedOrigins.has(origin)) {
      // A site that served pages and then breaks connections is asked for less, also when it does not stay down (#978). One can be chance.
      const broken = (this.brokenConnections.get(origin) ?? 0) + 1;
      this.brokenConnections.set(origin, broken);
      if (broken >= MAX_BROKEN_CONNECTIONS) this.slow(origin, this.now(), "connection");
    }
    const streak = this.failures.get(origin) ?? { count: 0, since: this.now(), urls: new Set<string>() };
    if (distinct && (this.deadUrls.has(url) || (streak.urls.has(url) && !this.reachedUrls.has(url)))) return;
    streak.urls.add(url);
    streak.count++;
    this.failures.set(origin, streak);
    if (streak.count < MAX_FAILED_NAVIGATIONS) return;
    this.failures.delete(origin);
    // Something else of the site loaded meanwhile: this origin fails, not the site. Nothing else did: the site, or the network of this machine, is down.
    // An embedded frame of another party that fails is a pause for that frame, never an outage of the site.
    if (this.ofSite(origin) && ![...this.loadedOrigins].some(([other, at]) => other !== origin && at >= streak.since)) {
      this.outageUrls.set(origin, streak.urls);
      const served = distinct ? this.servedUrls.get(origin) : undefined;
      return this.noteOutage(origin, url, streak.since, served);
    }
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

/** How long one command of the sweep waits for the site in all: the pauses of 5, 10, 20 and 40 minutes. After that a person or the run decides. */
export const SITE_WAIT_SECONDS = 5400;

const upFirst = (text: string): string => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;

/**
 * Run a command of the sweep, and when the site is down or refuses the run: say so, wait out the pause and run the
 * command again. What it measured before counts, so nothing is asked of the site twice. A command that waits says so
 * every time, and gives up with the reason when the pauses together take longer than SITE_WAIT_SECONDS (#978).
 */
export async function whenSiteAnswers<T>(work: () => Promise<T>, options: { blockade?: Blockade | undefined; say?: (line: string) => void; now?: () => number; sleep?: (ms: number) => Promise<void> } = {}): Promise<T> {
  const blockade = options.blockade ?? current?.blockade;
  if (!blockade) return work();
  const now = options.now ?? Date.now;
  const say = options.say ?? ((line: string): void => void process.stderr.write(`${line}\n`));
  const sleep = options.sleep ?? ((ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)));
  let waitedMs = 0;
  for (;;) {
    let held = false;
    for (let entry = await blockade.sweepWaits(); entry; entry = await blockade.sweepWaits()) {
      held = true;
      const wait = Math.max(1000, endOf(entry)! - now());
      const until = timeOfDay(new Date(now() + wait).toISOString());
      if (waitedMs + wait > SITE_WAIT_SECONDS * 1000) throw new Error(`${whyNl(entry)}. loep wachtte hier al ${Math.round(waitedMs / 60_000)} minuten op de site en stopt nu. Wat gemeten is, blijft staan. Meet niet meteen opnieuw: wacht tot de site in een gewone browser weer laadt, op zijn vroegst om ${until}, en draai dan hetzelfde commando opnieuw. Blijft de site weg, leg het dan aan de gebruiker voor`);
      say(`${upFirst(whyNl(entry))}. loep vraagt de site niets, wacht tot ${until} en kijkt dan of ze weer antwoordt`);
      noteTimelineWait("blockade", wait);
      await sleep(wait);
      waitedMs += wait;
    }
    if (held) say("De site antwoordt weer: de meting gaat verder");
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof SiteUnavailable)) throw error;
    }
  }
}

/** Stop a command of the sweep when the site as a whole is down or refuses the run, also when a probe already turned that into another error (#978). */
export function throwIfSiteUnavailable(): void {
  const entry = current?.blockade.heldUp();
  if (entry) throw new SiteUnavailable(entry.url, entry);
}
