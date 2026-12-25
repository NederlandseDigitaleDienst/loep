import { existsSync, rmSync } from "node:fs";
import { announceSiteOrigins } from "../lib/login.ts";
import { join } from "node:path";
import type { BrowserContext, Page, Response } from "playwright";
import { confirmLogin, openContext, openTab, PAGE_LIMITS_MS, withPages } from "../browser/open.ts";
import { launchBrowser, loadPage } from "../browser/session.ts";
import type { SettleNote } from "../browser/settle.ts";
import { readJson, sha256, slugForUrl, writeFileAtomic, writeJson } from "../lib/canonical.ts";
import { countByKind, documentKind, isImageFile, kindOfContentType, REDIRECTS_ELSEWHERE_NL, startedDownload, type DocumentKind, type DocumentTotals, type InventoryDocument } from "../lib/documents.ts";
import type { Vendor } from "../lib/evaluation.ts";
import { isLocalHost, trialFetch } from "../lib/writes.ts";
import { ignoreSecrets, isLogout, loginCookieHeader, LoginExpired, noteLogoutUrl, runLoginMark } from "../lib/login.ts";
import { stepStart, writeManifest } from "../lib/manifest.ts";
import { gaveNoAnswer, NO_ANSWER } from "../lib/no-answer.ts";
import { loginScreenReason, notHtmlReason } from "../lib/left-out.ts";
import { excludedBy, excludedPathsOfRun, isInScope, isOwnAddress, notFoundProbes, originsOfRun, privateFromPublicSite, scopePrefix, siteOrigins } from "../lib/origins.ts";
import { rankSearchTerms, type SearchTermPage } from "../lib/searchterm.ts";

export interface InventoryPage {
  url: string;
  /** Where the browser was once the page had loaded, when that is not `url`: the server redirected, or a script changed the address. Absent when it stayed on `url`, and in older runs. */
  finalUrl?: string;
  /** Only when `finalUrl` has an anchor: what a visitor finds there. Absent otherwise, and in older runs. */
  anchor?: AnchorLanding;
  slug: string;
  status: number | null;
  title: string;
  lang: string | null;
  /** Hash of the component vocabulary: pages with the same value share a template. */
  templateHash: string;
  /** Hash of the normalised DOM including shadow roots: the fingerprint of what was evaluated. */
  contentHash: string;
  foundVia: string[];
  counts: Record<string, unknown>;
  /** Words of visible text in the main region (or the body without one): the length of the page, for choosing on variation. Absent in older runs. */
  words?: number;
  /** The widths the stylesheets name in a media or container query, for the explorer. Absent in older runs. */
  breakpoints?: number[];
  /** Milliseconds from asking for the page until it was loaded and quiet, as every step of the sweep waits for it. Absent in older runs. */
  loadMs?: number;
  /** What held the network while the page settled: requests that took too long, or what held it until the cap. Absent when nothing was slow, and in older runs. */
  settle?: SettleNote;
  /** What there is to operate: links, and the other controls. The sweep takes longer the more there is. Absent in older runs. */
  operable?: { links: number; controls: number };
}

/**
 * Where an address that leads to an anchor lands. Chromium gives focus to the target of the anchor
 * when it can take focus (a link, a field, an element with tabindex); only then does WCAG 2.4.11
 * apply. `coveredBy`: the element painted over the middle of the focused target, as in the Tab walk.
 */
export interface AnchorLanding {
  /** The anchor as the address names it, without `#`. */
  id: string;
  /** Whether the page has an element with that id, or a link with that name. */
  found: boolean;
  /** Whether the target, or an element in it, has focus after the jump. */
  focused: boolean;
  /** Only when focused: whether the target is in the window. */
  inViewport: boolean | null;
  coveredBy: string | null;
}

export interface Inventory {
  baseUrl: string;
  /** The origin of the start address. */
  origin: string;
  /** Every origin of the site, `origin` first, then each one given with `--also-origin`. Absent in older runs, which have only `origin`; read it with `siteOrigins`. */
  origins?: string[];
  sitemapUrls: number;
  /** The address asked for to see the page for a missing address, on `origin`. */
  notFoundProbe: string;
  /** The same address on every origin of the site, `notFoundProbe` first. Absent in older runs; read it with `notFoundProbes`. */
  notFoundProbes?: string[];
  pages: InventoryPage[];
  skipped: { url: string; reason: string }[];
  /** Site-wide totals of the features whose absence makes a criterion "not applicable". */
  totals: Record<string, number>;
  /** Whose components the site is built with, when the one who started the run said so. */
  vendor?: Vendor;
  /** Documents on the origins of the run that a page links to or the sitemap names. Absent in older runs. */
  documents?: InventoryDocument[];
  /** How many documents there are, here and on other origins. Absent in older runs. */
  documentTotals?: DocumentTotals;
  /** Only in a run with a login: the addresses of links that log out. None was followed, and no browser of the run asks for them. */
  logoutLinks?: string[];
  /** The search term of the run (`type <ref> search`): the word with the highest tf-idf over the pages (see `rankSearchTerms`). Absent in older runs and when no page offers a word; then the term is `test`. */
  searchTerm?: string;
  /** The next words of that ranking, best first, for the explorer to try when the term finds nothing. Absent in older runs and when there are none. */
  searchTermAlternatives?: string[];
  /**
   * Origins outside the run that a page of the site read content from with GET (fetch or XHR), with the
   * pages that did and how many such answers came. A session without `--strict` and the sweep let those requests
   * through, so what they load is measured; only with `--also-origin` does the origin join the run, to be opened,
   * sent to and sampled. Absent in older runs.
   */
  readsOutsideRun?: ReadOutsideRun[];
  /**
   * The parts of the site the run leaves out (`--exclude-path`), each with how many addresses below it the inventory
   * found and did not open. No later step opens a page below one. Absent when none was given, as in every older run.
   */
  excludedPaths?: ExcludedPath[];
  /**
   * Pages of the site that gave no answer, also not after waiting, and that a second call with the same options
   * asks for again. They are in `skipped` as well. Absent when there are none, when a page stayed silent in two
   * calls while the rest of the site answered, and in older runs.
   */
  unanswered?: string[];
}

export interface ExcludedPath {
  /** The origin and the path, as `parseExcludedPath` gives it. */
  path: string;
  /** Different addresses below it that a link, the sitemap or a frame led to. */
  found: number;
}

export interface ReadOutsideRun {
  origin: string;
  pages: string[];
  requests: number;
}

export interface InventoryOptions {
  baseUrl: string;
  out: string;
  maxPages: number;
  /** Further origins of the same site, such as its documentation on a subdomain (`--also-origin`). */
  alsoOrigins?: string[] | undefined;
  /** Parts of the site that are not part of the evaluation, such as the pages visitors make on a platform (`--exclude-path`). */
  excludePaths?: string[] | undefined;
  /**
   * The population as a list (`--urls`): visit exactly these URLs and follow no links. `sample` draws from
   * them as from any inventory (#898).
   */
  fixedUrls?: string[] | undefined;
  /**
   * Pages whoever leads the evaluation chose on purpose (`--chosen`): always visited first and always in the
   * sample, marked as chosen. Without `--urls` the inventory still follows links from the start page; with it
   * they join the list. A list that is all chosen is the fixed sample of a repeat or of `quick` (#898).
   */
  chosenUrls?: string[] | undefined;
  /** Whole milliseconds between two navigations to the same host, as the run was given it (`--navigation-delay`): part of what makes a second call the same inventory (#775). */
  navigationDelayMs?: number | null | undefined;
  /** How long the walk waits before it asks again for the pages that gave no answer; a test shortens it. */
  noAnswer?: NoAnswerPace | undefined;
  vendor?: Vendor | undefined;
}

/** The waits before each round of pages that gave no answer, and the time between two pages in such a round. */
export interface NoAnswerPace {
  waitsMs: readonly number[];
  spacingMs: number;
}

/**
 * A site that closes the door after a burst of pages opens it again within seconds to a minute; the rounds after
 * that go slower, so that they do not close it again.
 */
const NO_ANSWER_PACE: NoAnswerPace = { waitsMs: [5_000, 15_000, 30_000, 60_000], spacingMs: 3_000 };
/** How long the site gets to show that it answers at all before a round starts. */
const ANSWERS_AGAIN_MS = 10_000;

/**
 * What decides which pages an inventory visits. A second call with the same `--out` goes on where an
 * interrupted one stopped only when all of this is the same: otherwise it is another inventory, whose
 * pages the earlier one says nothing about (#775).
 */
export interface InventoryDelineation {
  baseUrl: string;
  origins: string[];
  maxPages: number;
  fixedUrls: string[] | null;
  /** Absent in the progress of an inventory from before `--chosen`: none were chosen then. */
  chosenUrls?: string[] | null;
  excludePaths: string[];
  navigationDelayMs: number | null;
  loggedIn: boolean;
}

/**
 * The file in the run that says how far the inventory came. It stays after the inventory is done: a
 * second call reads it, and in a sealed run it is evidence of how the pages were found (#775).
 */
export const PROGRESS_FILE = "inventory-progress.json";
const PROGRESS_FORMAT = 1;

/**
 * How far the inventory came, written after every page, so that an interrupted walk costs the pages it
 * did not come to and not the ones it did: a limit of the tool, a 429, a browser that crashed, a machine
 * that restarted (#775). The map holds what the walk keeps between two pages; the rest of the inventory
 * is derived from it.
 */
interface InventoryProgress {
  format: typeof PROGRESS_FORMAT;
  delineation: InventoryDelineation;
  sitemapUrls: number;
  foundVia: [string, string[]][];
  pages: InventoryPage[];
  skipped: Inventory["skipped"];
  documents: [string, DocumentKind | null][];
  elsewhere: [string, DocumentKind][];
  downloads: string[];
  linksTo: [string, InventoryDocument["linkedFrom"]][];
  pageTypes: [string, string | null][];
  probedAsDocument: [string, DocumentProbe][];
  logoutLinks: string[];
  readsOutside: [string, { pages: string[]; requests: number }][];
  searchTexts: SearchTermPage[];
  excludedFound: [string, string[]][];
  privateFrames: string[];
  failedLoadsProbed: number;
  /**
   * The counts the walk orders by (see `nextAddress`), with the places where a number is no year. It
   * cannot be rebuilt from the pages alone: while walking, every candidate marks the places where a
   * number is no year, and those marks decide how a year is counted afterwards (#775).
   */
  visited: [string, number][];
  /**
   * True once the inventory itself is written. A run that was interrupted leaves the file of the
   * earlier walk, and the inventory of an earlier run may still stand in the map: a second call only
   * trusts an inventory.json that a finished run wrote next to this file (#775).
   */
  finished: boolean;
  /** The addresses that gave no answer, each with the number of calls in which it stayed silent. Absent in the progress of an older inventory. */
  unanswered?: [string, number][];
}

const FAILED_TO_LOAD = "failed to load: ";

/** The pages of an earlier call that gave no answer, with the calls that took: a second call asks for them again. */
function unansweredBefore(progress: InventoryProgress | null): Map<string, number> {
  if (progress === null) return new Map();
  return new Map(progress.unanswered ?? progress.skipped.filter((entry) => entry.reason.startsWith(FAILED_TO_LOAD) && gaveNoAnswer(entry.reason)).map((entry) => [entry.url, 1]));
}

/** The part of the delineation that two inventories differ in, as the option that names it; null when they are the same inventory. */
export function delineationDifferenceNl(stored: InventoryDelineation, current: InventoryDelineation): string | null {
  if (stored.baseUrl !== current.baseUrl) return "het startadres";
  if (stored.origins.join(" ") !== current.origins.join(" ")) return "--also-origin";
  if (stored.maxPages !== current.maxPages) return "--max-pages";
  if (stored.navigationDelayMs !== current.navigationDelayMs) return "--navigation-delay";
  if (stored.excludePaths.join(" ") !== current.excludePaths.join(" ")) return "--exclude-path";
  if ((stored.fixedUrls ?? []).join("\n") !== (current.fixedUrls ?? []).join("\n")) return "--urls";
  if ((stored.chosenUrls ?? []).join("\n") !== (current.chosenUrls ?? []).join("\n")) return "--chosen";
  if (stored.loggedIn !== current.loggedIn) return "de inlogsessie van de run";
  return null;
}

/** What an earlier call in this map wrote about how far it came; null when it wrote nothing, or a file of another form that cannot be read. */
async function readProgress(out: string): Promise<InventoryProgress | null> {
  const path = join(out, PROGRESS_FILE);
  if (!existsSync(path)) return null;
  try {
    const stored = await readJson<InventoryProgress>(path);
    return stored.format === PROGRESS_FORMAT && Array.isArray(stored.pages) && Array.isArray(stored.visited) && typeof stored.finished === "boolean" && stored.delineation !== undefined ? stored : null;
  } catch {
    return null;
  }
}

const NOT_FOUND_PATH = "/deze-pagina-bestaat-niet-toegankelijkheidsonderzoek";

export async function fetchSitemapUrls(origin: string): Promise<string[]> {
  const seen = new Set<string>();
  const queue = [`${origin}/sitemap.xml`];
  const urls = new Set<string>();
  while (queue.length > 0) {
    const sitemap = queue.shift()!;
    if (seen.has(sitemap)) continue;
    seen.add(sitemap);
    const response = await trialFetch(sitemap).catch((error: Error) => {
      process.stderr.write(`inventory: sitemap ${sitemap} niet gelezen (${error.message.split("\n")[0]}); de pagina's komen dan alleen uit de links\n`);
      return null; // empty: said above, and the pages come from the links
    });
    if (!response?.ok) continue;
    const found = sitemapEntries(await response.text(), sitemap, origin);
    queue.push(...found.sitemaps);
    for (const page of found.pages) urls.add(page);
  }
  return [...urls].sort();
}

/**
 * The nested sitemaps and the pages on the origin that one sitemap names. A relative location is
 * read against the address of the sitemap; one that is no address at all is skipped, so that one
 * broken entry does not stop the inventory.
 */
export function sitemapEntries(text: string, sitemap: string, origin: string): { sitemaps: string[]; pages: string[] } {
  const sitemaps: string[] = [];
  const pages: string[] = [];
  for (const location of parseSitemap(text)) {
    let url: URL;
    try {
      url = new URL(location, sitemap);
    } catch {
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    if (url.pathname.endsWith(".xml") || url.pathname.endsWith(".xml.gz")) sitemaps.push(url.href);
    else if (url.origin === origin) pages.push(normaliseUrl(url.href));
  }
  return { sitemaps, pages };
}

/**
 * In a run without a login: the pages that show a password field, said right after the inventory.
 * A part behind a login is otherwise found only by the explorer or the gate, after hours of work
 * that has to be done again once a person has logged in. Null when there is nothing to say.
 */
export function passwordPagesNl(pages: Pick<InventoryPage, "url" | "counts">[], loggedIn: boolean): string | null {
  if (loggedIn) return null;
  const found = pages.filter((entry) => typeof entry.counts.passwordFields === "number" && entry.counts.passwordFields > 0).map((entry) => entry.url);
  if (found.length === 0) return null;
  const named = found.length === 1 ? found[0] : `${found[0]} en ${found.length - 1} meer`;
  return `let op: ${found.length === 1 ? "één pagina toont" : `${found.length} pagina's tonen`} een wachtwoordveld (${named}), en er is niet ingelogd. Staat een deel van de site achter een inlog, dan wordt dat deel niet onderzocht. Of het erbij hoort, kiest de gebruiker: is dat nog niet gevraagd, vraag het dan voordat je verdergaat. Hoort het erbij, laat dan een mens inloggen met loep audit login en begin opnieuw met inventory, in een nieuwe map`;
}

/**
 * In a run that may not send: the pages with a form, and the embedded frames on another origin
 * with one, said right after the inventory. What only shows after sending then stays open as
 * "versturen niet toegestaan", and only a new inventory can declare a test environment. A form
 * that every page has, such as a search in the header, is left out: it is mostly a search that
 * asks with GET, which is always allowed. Null when there is nothing to say. A chat without a
 * form element is not counted.
 */
export function formPagesNl(pages: Pick<InventoryPage, "url" | "counts" | "foundVia">[], origins: string | readonly string[], writesAllowed: boolean): string | null {
  if (writesAllowed) return null;
  const ownOrigins = typeof origins === "string" ? [origins] : origins;
  const forms = (entry: (typeof pages)[number]): number => (typeof entry.counts.forms === "number" ? entry.counts.forms : 0);
  const isFrame = (entry: (typeof pages)[number]): boolean => entry.foundVia.length > 0 && entry.foundVia.every((via) => via.startsWith("iframe:"));
  const own = pages.filter((entry) => !isFrame(entry));
  const everywhere = own.length > 0 ? Math.min(...own.map(forms)) : 0;
  const withForm = own.filter((entry) => forms(entry) > everywhere).map((entry) => entry.url);
  const frames = pages.filter((entry) => isFrame(entry) && !ownOrigins.includes(new URL(entry.url).origin) && forms(entry) > 0).map((entry) => entry.url);
  if (withForm.length === 0 && frames.length === 0) return null;
  const named = (urls: string[]): string => (urls.length === 1 ? urls[0]! : `${urls[0]} en ${urls.length - 1} meer`);
  const parts = [
    withForm.length > 0 ? `${withForm.length === 1 ? "één pagina heeft" : `${withForm.length} pagina's hebben`} een formulier dat niet op elke pagina staat (${named(withForm)})` : null,
    frames.length > 0 ? `${frames.length === 1 ? "één ingesloten venster op een ander adres heeft" : `${frames.length} ingesloten vensters op een ander adres hebben`} een formulier (${named(frames)})` : null,
  ].filter(Boolean);
  const frameOrigins = [...new Set(frames.map((url) => new URL(url).origin))];
  const lead = `let op: dit onderzoek mag niet versturen, en ${parts.join(", en ")}. Wat pas na versturen verschijnt (een melding van de server, een bevestiging, het antwoord van een chat), blijft open als "versturen niet toegestaan". `;
  // A site on this machine is no declaration: it gets --allow-writes, and a window on this machine gets a grant of its own next to it.
  if (ownOrigins.length > 0 && isLocalHost(new URL(ownOrigins[0]!).hostname)) {
    const localFrames = frameOrigins.filter((origin) => isLocalHost(new URL(origin).hostname));
    const remoteFrames = frameOrigins.filter((origin) => !localFrames.includes(origin));
    const windows = localFrames.length > 0 ? localFrames.map((origin) => ` --test-environment ${origin}`).join("") : remoteFrames.length > 0 ? ` --test-environment ${remoteFrames.length === 1 ? remoteFrames[0] : "<origin>"} --declared-by "<naam>, <functie>"` : "";
    return `${lead}Begin dan opnieuw met inventory, in een nieuwe map, met --allow-writes${windows}`;
  }
  const declare = `--test-environment ${withForm.length === 0 && frameOrigins.length === 1 ? frameOrigins[0] : "<origin>"} --declared-by "<naam>, <functie>"`;
  return `${lead}Is er een testomgeving, begin dan opnieuw met inventory, in een nieuwe map, met ${declare}${frames.length > 0 ? "; voor een venster op een ander adres kan dat de origin van alleen dat venster zijn, en moeten er meer adressen bij, herhaal dan --test-environment" : ""}`;
}

/**
 * The pages that read content from an origin outside the run, said right after the inventory. A
 * session without `--strict` and the sweep let such a request through, so a block filled by it is measured, but
 * the origin does not join the run: no navigation there, nothing sent there, no page of it in the sample. Which
 * origins belong to the run is decided here and cannot change later. Null when there is nothing to say.
 */
export function readsOutsideRunNl(reads: readonly ReadOutsideRun[] | undefined): string | null {
  if (!reads || reads.length === 0) return null;
  const pages = new Set(reads.flatMap((entry) => entry.pages)).size;
  const shown = reads.slice(0, 5).map((entry) => `${entry.origin} (${entry.pages.length === 1 ? entry.pages[0] : `${entry.pages[0]} en ${entry.pages.length - 1} meer`})`);
  const listed = reads.length > shown.length ? [...shown, `en ${reads.length - shown.length} meer`] : shown;
  const flags = reads.length <= 3 ? reads.map((entry) => `--also-origin ${entry.origin}`).join(" ") : "--also-origin <origin> voor elk adres dat erbij hoort";
  return (
    `let op: ${pages === 1 ? "één pagina haalt" : `${pages} pagina's halen`} met GET inhoud op van een adres buiten de run: ${listed.join(", ")}. ` +
    `Een sessie zonder --strict en de veegronde laten die verzoeken door, dus wat zo in de pagina komt, wordt mee gemeten. ` +
    `Dat adres hoort daarmee niet bij de run: loep opent er geen pagina, verstuurt er niets heen en neemt het niet op in de steekproef. ` +
    `Of die partij bij het onderzoek hoort, kiest de gebruiker: is dat nog niet gevraagd, vraag het dan voordat je verdergaat. ` +
    `Hoort ze erbij, zodat loep er pagina's opent of iets heen verstuurt, begin dan opnieuw met inventory, in een nieuwe map, met ${flags}. Zo niet, dan valt ze verder buiten de afbakening`
  );
}

/**
 * The same note for a later step (`sample`, `explore`), read from the inventory of the run: it stays
 * as long as an origin it names is not one of the origins of the run. Null for a run without it.
 */
export function readsOutsideRunOfRunNl(found: Pick<Inventory, "origin" | "origins" | "readsOutsideRun">): string | null {
  const site = new Set(siteOrigins(found));
  return readsOutsideRunNl(found.readsOutsideRun?.filter((entry) => !site.has(entry.origin)));
}

/** Answers that put content in a page: data or markup, not an image, a script or an empty answer such as a measuring beacon gets. */
const CONTENT_TYPE = /^\s*(application\/([\w.-]+\+)?(json|xml)|application\/xhtml\+xml|text\/(html|plain|xml|csv))\s*(;|$)/i;

/**
 * The origin outside the site that a page itself read content from: a GET by fetch or XHR from the
 * page, not from a frame in it, answered with data or markup. Null for any other answer. A frame
 * may read elsewhere in a session, the way it does for every visitor; the page may not.
 */
export function contentReadOutside(response: Pick<Response, "status" | "headers" | "url" | "frame" | "request">, origins: readonly string[]): string | null {
  try {
    const request = response.request();
    if (request.method() !== "GET" || !["fetch", "xhr"].includes(request.resourceType())) return null;
    if (response.frame().parentFrame() !== null) return null;
    if (response.status() < 200 || response.status() >= 300 || response.status() === 204) return null;
    if (!CONTENT_TYPE.test(response.headers()["content-type"] ?? "")) return null;
    const { origin, protocol } = new URL(response.url());
    if (protocol !== "http:" && protocol !== "https:") return null;
    return origins.includes(origin) ? null : origin;
  } catch {
    // An answer of a worker has no frame: no read of the page.
    return null;
  }
}

/**
 * Where an address sits in the site: each segment of its path, then its query as one level
 * deeper. A page with a query (`?page=2`) is thus one level below the page without.
 */
export function addressLevels(url: string): string[] {
  const parsed = new URL(url);
  const segments = parsed.pathname.split("/").filter(Boolean);
  return parsed.search ? [...segments, parsed.search] : segments;
}

const levelKey = (levels: string[], depth: number): string => levels.slice(0, depth).join("\n");

/**
 * The links of a page that the inventory goes on with. A page that redirected to another site counts
 * the links of that site as its own, so without this the rest of the inventory walks that site. The
 * start address may redirect: the address a person gave is the site, wherever it landed.
 */
export function linksToFollow(links: readonly string[], origins: readonly string[], isStart: boolean, prefix = `${origins[0]}/`): string[] {
  return links.filter((link) => (isStart && !isOwnAddress(link, origins)) || isInScope(link, origins, prefix));
}

/**
 * The levels by which the order takes turns. On a site with more than one origin the origin is
 * the first level, so each origin of the site gets its share before the parts within it do. An
 * address on another origin (an embedded frame) counts as one of the first origin, as it always
 * did, so a site with one origin is visited in the same order as before.
 */
function visitLevels(url: string, origins: readonly string[]): string[] {
  if (origins.length <= 1) return addressLevels(url);
  const origin = new URL(url).origin;
  return [origins.includes(origin) ? origin : origins[0]!, ...addressLevels(url)];
}

/** A year (`2024`): an archive by year keeps its years apart, so that each year gets its turn (#479). */
const YEAR = /^(?:19|20)\d{2}$/;
/** A segment that only numbers or identifies a page (`1630`, a uuid, a long hex hash): pages that differ only there are one kind. */
const ID_SEGMENT = /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?=[a-f]*\d)[0-9a-f]{16,})$/i;
/** Where an address ends: the page itself, as a level next to the parts below it. */
const PAGE_ITSELF = "\u0000";

/** The levels of an address with each numbering or identifying segment as `N`, years too. */
const shapeOf = (levels: string[]): string[] => levels.map((level) => (ID_SEGMENT.test(level) ? "N" : level));

/**
 * The key in `visited` that marks a place in the site where a number is no year (`/groep/1630`):
 * there a number that looks like a year (`/groep/2005`) is a number like its neighbors. The key
 * starts with a character no path does, so it never meets a count.
 */
const numbersAt = (shape: string[], index: number): string => `\u0001${levelKey(shape, index)}`;

/** Mark the places in the address where a number is no year (see numbersAt). */
function noteNumbers(visited: Map<string, number>, levels: string[]): void {
  const shape = shapeOf(levels);
  levels.forEach((level, index) => {
    if (/^\d+$/.test(level) && !YEAR.test(level)) visited.set(numbersAt(shape, index), 1);
  });
}

/**
 * The levels by which visits are counted: the levels of the address with each numbering or
 * identifying segment as `N`, and the page itself as a last level. Pages of one kind
 * (`/groep/1630`, `/groep/1631`) then share their counts, and a kind one level deeper
 * (`/groep/N/onderdeel/N`) competes with them for its share of the limit instead of waiting
 * until every page of the kind above it is visited (#620). A year stays itself, unless a number
 * that is no year was found at the same place: the ids of a site run through the years too.
 * For an address that shares its levels with no other, the last level changes nothing in the order.
 */
function countLevels(levels: string[], visited: Map<string, number>): string[] {
  const shape = shapeOf(levels);
  return [...shape.map((level, index) => (level === "N" && YEAR.test(levels[index]!) && !visited.has(numbersAt(shape, index)) ? levels[index]! : level)), PAGE_ITSELF];
}

/** Record that an address was visited: every part of the site it sits in has one more page. */
export function noteVisited(visited: Map<string, number>, url: string, origins: readonly string[] = []): void {
  const raw = visitLevels(url, origins);
  noteNumbers(visited, raw);
  const levels = countLevels(raw, visited);
  for (let depth = 1; depth <= levels.length; depth++) {
    const key = levelKey(levels, depth);
    visited.set(key, (visited.get(key) ?? 0) + 1);
  }
}

/**
 * The next address to visit, so that a limit on the number of pages covers the site in its
 * breadth. Of the candidates, the one in the part of the site (first path segment) with the
 * fewest visited pages goes first; within that part, the one in the sub-part with the fewest,
 * and so on down the path. A shallower address goes before a deeper one with the same counts,
 * and the address itself decides a tie, so the order never depends on timing. Where two addresses
 * first differ in a part of the path that starts with a year, the later year goes first: an archive
 * by year is then visited from its newest pages, not from 1988 on (#479). A part full of
 * tag pages or pages of a list (`/blog/tag/x/page/2`) thus gets its turn like any other part,
 * instead of filling the limit because its addresses come first in the alphabet. With more than
 * one origin, the origin comes before the first path segment (see visitLevels). The places where
 * a candidate has a number that is no year are marked in `visited` (see numbersAt).
 */
export function nextAddress(candidates: Iterable<string>, visited: Map<string, number>, origins: readonly string[] = []): string | undefined {
  const urls = [...candidates];
  // The places where a number is no year, from every address known so far, before any is counted.
  for (const url of urls) noteNumbers(visited, visitLevels(url, origins));
  let best: { url: string; counts: number[]; levels: string[] } | undefined;
  for (const url of urls) {
    const levels = visitLevels(url, origins);
    const counted = countLevels(levels, visited);
    const counts = counted.map((_, index) => visited.get(levelKey(counted, index + 1)) ?? 0);
    const order = best === undefined ? -1 : compareCounts(counts, best.counts) || compareTied(url, levels, best.url, best.levels);
    if (order < 0) best = { url, counts, levels };
  }
  return best?.url;
}

/** A part of a path that starts with a year, such as `2024` or `2024-05-01-besluit`. */
const YEAR_FIRST = /^(?:19|20)\d{2}(?!\d)/;

/** The order of two addresses with the same counts: the later year where they first differ in a year, and otherwise the alphabet. */
function compareTied(a: string, aLevels: string[], b: string, bLevels: string[]): number {
  const differs = aLevels.findIndex((level, index) => level !== bLevels[index]);
  const [left, right] = [aLevels[differs], bLevels[differs]];
  if (left !== undefined && right !== undefined && YEAR_FIRST.test(left) && YEAR_FIRST.test(right)) return left > right ? -1 : 1;
  return a < b ? -1 : 1;
}

function compareCounts(a: number[], b: number[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) if (a[index] !== b[index]) return a[index]! - b[index]!;
  return a.length - b.length;
}

/** The reason recorded for an address left out because the limit on pages was reached. */
export const pageLimitReason = (maxPages: number): string => `page limit of ${maxPages} reached`;

/** The reason recorded for an embedded window on this machine or a local network, on a site that is not there itself. */
export const PRIVATE_FRAME_REASON = "embedded frame on a local or private address, on a site that is not local: not visited and not in the scope";

/**
 * The part of the site an address belongs to, as `pageLimitNl` names it: the first path segment,
 * or the origin of another site. On a site with more than one origin, the origin and the first
 * path segment ("https://docs.example.nl/handleiding").
 */
function sectionOf(url: string, origins: readonly string[]): string {
  const parsed = new URL(url);
  if (!origins.includes(parsed.origin)) return parsed.origin;
  const first = parsed.pathname.split("/").filter(Boolean)[0];
  const path = first === undefined ? "/" : `/${first}`;
  return origins.length > 1 ? `${parsed.origin}${path}` : path;
}

/** At most this many parts of the site are named one by one in the warning about the limit. */
const SECTIONS_NAMED = 12;

/**
 * Said right after the inventory when the limit on pages was reached: per part of the site how
 * many pages were visited and how many were left out. What is left out never reaches the sample,
 * and the line with the totals does not say which part is missing. Null when the limit was not reached.
 */
export function pageLimitNl(found: Pick<Inventory, "origin" | "notFoundProbe" | "pages" | "skipped"> & Partial<Pick<Inventory, "origins" | "notFoundProbes" | "documentTotals">>, maxPages: number): string | null {
  const omitted = found.skipped.filter((entry) => entry.reason === pageLimitReason(maxPages));
  if (omitted.length === 0) return null;
  const origins = siteOrigins(found);
  const probes = notFoundProbes(found);
  const sections = new Map<string, { visited: number; omitted: number }>();
  const count = (url: string, field: "visited" | "omitted"): void => {
    const section = sectionOf(url, origins);
    const entry = sections.get(section) ?? { visited: 0, omitted: 0 };
    entry[field]++;
    sections.set(section, entry);
  };
  for (const entry of found.pages) if (!probes.includes(entry.url)) count(entry.url, "visited");
  for (const entry of omitted) count(entry.url, "omitted");
  const ranked = [...sections.entries()].sort(([a, x], [b, y]) => y.visited + y.omitted - (x.visited + x.omitted) || a.localeCompare(b));
  const named = ranked.slice(0, SECTIONS_NAMED);
  const width = Math.max(...named.map(([section]) => section.length));
  const lines = named.map(([section, entry]) => `  ${section.padEnd(width)}  ${String(entry.visited).padStart(4)} bezocht, ${String(entry.omitted).padStart(4)} weggelaten`);
  const rest = ranked.slice(SECTIONS_NAMED);
  if (rest.length > 0) {
    const sum = (field: "visited" | "omitted"): number => rest.reduce((total, [, entry]) => total + entry[field], 0);
    lines.push(`  en ${rest.length} ${rest.length === 1 ? "ander gedeelte" : "andere gedeelten"}: samen ${sum("visited")} bezocht, ${sum("omitted")} weggelaten`);
  }
  return [
    `LET OP: de grens van ${maxPages} pagina's (--max-pages) is bereikt. ${omitted.length === 1 ? "Eén gevonden pagina is" : `${omitted.length} gevonden pagina's zijn`} niet bezocht, en wat alleen via die pagina's te vinden is, ontbreekt ook in deze telling. De bezochte pagina's zijn over de gedeelten van de site verdeeld. Per gedeelte (${origins.length > 1 ? "de origin en het eerste deel van het pad" : "het eerste deel van het pad"}):`,
    ...lines,
    // No document on the visited pages says nothing about the pages left out: an archive often holds them all.
    ...(found.documentTotals?.onSite === 0 ? ["Op de bezochte pagina's staat geen enkel document. Onder de weggelaten pagina's kunnen er wel staan, en dan is een criterium dat op documenten wordt beoordeeld niet op documenten onderzocht."] : []),
    "Wat niet is bezocht, komt niet in de steekproef. Ontbreekt een gedeelte dat erbij hoort, of is het aandeel van een gedeelte veel kleiner dan op de site, begin dan opnieuw met inventory in een nieuwe map, met een hogere --max-pages of met --urls.",
  ].join("\n");
}

/**
 * Statuses that say the server refused the visit rather than served a page: 401 (login),
 * 403 (a firewall or bot filter) and 429 (rate limit).
 */
const REFUSAL_STATUSES = new Set([401, 403, 429]);

/**
 * Thresholds for an inventory that was refused rather than run. 90% and not 100%: a firewall
 * often lets the odd page through (9 of 10 refused was seen), and those few pages do not make
 * a site that can be evaluated. A site with some pages behind a login or a rate limit that kicks
 * in late stays far below 90%. At least 5 pages, so a short `--urls` list with one protected
 * page among two or three does not stop the run on a single answer.
 */
export const REFUSED_SHARE = 0.9;
export const REFUSED_MIN_PAGES = 5;

/**
 * Said, and the run stopped, when (nearly) every visited page was refused with 401, 403 or 429.
 * The sitemap can still list every address, so a full inventory says nothing by itself; without
 * this the run reaches the explorer with only the error page as its page type. The 404 probe
 * does not count, nor does a page that did not load at all. Null when the site answered.
 */
export function refusedPagesNl(found: Pick<Inventory, "origin" | "notFoundProbe" | "pages"> & Partial<Pick<Inventory, "origins" | "notFoundProbes">>): string | null {
  const probes = notFoundProbes(found);
  const answered = found.pages.filter((entry) => !probes.includes(entry.url) && entry.status !== null);
  if (answered.length < REFUSED_MIN_PAGES) return null;
  const refused = answered.filter((entry) => REFUSAL_STATUSES.has(entry.status!));
  if (refused.length < answered.length * REFUSED_SHARE) return null;
  const perStatus = [...REFUSAL_STATUSES].map((status) => [status, refused.filter((entry) => entry.status === status).length] as const).filter(([, count]) => count > 0).map(([status, count]) => `${count} keer ${status}`).join(", ");
  return `de site weigert de bezoeken: ${refused.length} van de ${answered.length} bezochte pagina's gaven een weigering (${perStatus}). Waarschijnlijk houdt een firewall of botfilter loep tegen, of is inloggen nodig. Zo is er niets te onderzoeken, dus de run stopt hier. Wat er gebeurde staat in inventory.json. Vraag de beheerder van de site om loep toe te laten, of meld je aan met login, en begin dan opnieuw met inventory in een nieuwe map.`;
}

/**
 * Said, and the command ended with an error, when pages of the site gave no answer: whoever goes on without them
 * evaluates another site than was asked for. A second call takes over what is there and asks for the rest. Null when
 * nothing is missing, or when only pages are that stayed silent in two calls while the rest of the site answered:
 * those are in the inventory as not loaded, and the gate and the report name them.
 */
export function unansweredPagesNl(found: Pick<Inventory, "pages" | "unanswered">): string | null {
  const missing = found.unanswered ?? [];
  if (missing.length === 0) return null;
  const named = `${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ` en ${missing.length - 5} andere` : ""}`;
  const there = found.pages.length === 0 ? "Er is nog geen enkele pagina geladen" : `De ${found.pages.length} pagina's die wel laadden, staan in inventory.json`;
  return `de inventaris is niet compleet: ${missing.length === 1 ? "één pagina gaf" : `${missing.length} pagina's gaven`} geen antwoord, ook niet na wachten (${named}). ${there}. Draai hetzelfde commando nog een keer met dezelfde --out: dan vraagt loep alleen op wat ontbreekt. Blijft de site verbindingen weigeren, begin dan in een nieuwe map met een rustiger tempo, bijvoorbeeld --navigation-delay 5. Zwijgen alleen deze pagina's en antwoordt de rest van de site wel, dan komen ze na de tweede keer als niet geladen in het onderzoek.`;
}

export function parseSitemap(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((match) => match[1]!.replaceAll("&amp;", "&"));
}

export function normaliseUrl(url: string): string {
  const parsed = new URL(url);
  parsed.hash = "";
  return parsed.href;
}

/**
 * Where the browser landed, as the inventory records it: with its query only when the address asked
 * for has that same query. After a login a redirect can put a secret there, such as the `code` and
 * `state` of an OAuth or OpenID Connect redirect (RFC 6749, section 4.1.2), and the inventory goes
 * into tasks for agents. The anchor stays: `sample` needs to know whether one was added.
 */
export function landingAddress(requested: string, landed: string): string {
  const parsed = new URL(landed);
  if (parsed.search !== new URL(requested).search) parsed.search = "";
  return parsed.href;
}

const NON_PAGE = /\.(pdf|png|jpe?g|gif|svg|webp|ico|css|js|json|xml|txt|zip|woff2?|ttf|mp4|mp3|docx?|xlsx?|pptx?|odt|csv)$/i;

/**
 * A link on a page: where it leads, its text, and the file name of its `download` attribute (null without one, "" when it names none).
 * `pictured`: the link has no text of its own and holds a picture, as a thumbnail that opens the picture enlarged.
 */
interface Anchor {
  href: string;
  text: string;
  download: string | null;
  pictured: boolean;
}

/**
 * The kind of document a link leads to: by the extension of its address, or a picture file
 * linked with a text of its own, such as an organisation chart only offered as a picture. A
 * picture behind a thumbnail is that picture enlarged, and no document.
 */
export function linkedDocumentKind(anchor: Pick<Anchor, "href" | "pictured">): DocumentKind | null {
  return documentKind(anchor.href) ?? (isImageFile(anchor.href) && !anchor.pictured ? "image" : null);
}

/** Every link on the page with its text, through shadow roots. Which of them lead to a document is decided outside the page. */
function linksWithText(page: Page): Promise<Anchor[]> {
  return page.evaluate(() => {
    const found: { href: string; text: string; download: string | null; pictured: boolean }[] = [];
    const visit = (root: Document | ShadowRoot): void => {
      for (const element of root.querySelectorAll("*")) {
        if (element.shadowRoot) visit(element.shadowRoot);
        if (element.localName !== "a" && element.localName !== "area") continue;
        const raw = element.getAttribute("href");
        if (!raw) continue;
        try {
          const url = new URL(raw, document.baseURI);
          if (url.protocol !== "http:" && url.protocol !== "https:") continue;
          url.hash = "";
          const text = element.getAttribute("aria-label") || element.textContent?.trim() || element.querySelector("img")?.getAttribute("alt") || element.getAttribute("alt") || "";
          const pictured = !element.textContent?.trim() && element.querySelector("img, picture, svg, canvas") !== null;
          found.push({ href: url.href, text: text.replace(/\s+/g, " ").trim().slice(0, 200), download: element.getAttribute("download"), pictured });
        } catch {
          // Not a URL; nothing to follow.
        }
      }
    };
    visit(document);
    return found;
    // Chromium accepts some hosts that Node's URL rejects, such as one with a space in it.
  }).then((found) => found.filter((anchor) => URL.canParse(anchor.href)));
}

/** Documents asked for their size and date; beyond this they are recorded without. */
export const MAX_DOCUMENT_PROBES = 300;
const PROBE_TIMEOUT_MS = 8000;

/** What one HEAD request says about a document. `redirectsTo` is the address outside the site its address redirects to: then it is no document of the site. */
export type DocumentProbe = Pick<InventoryDocument, "bytes" | "lastModified" | "contentType" | "status" | "notAsked"> & { redirectsTo?: string };

/** One HEAD request: size, date and type as the server gives them. Redirects are followed only inside the origins of the site. */
export async function probeDocument(url: string, origins: string | readonly string[]): Promise<DocumentProbe> {
  const own = typeof origins === "string" ? [origins] : origins;
  const nothing = { bytes: null, lastModified: null, contentType: null, status: null };
  let address = url;
  try {
    for (let hop = 0; hop < 4; hop++) {
      if (!own.includes(new URL(address).origin)) return { ...nothing, notAsked: REDIRECTS_ELSEWHERE_NL, redirectsTo: address };
      // A document behind a login is asked about with the session of the run.
      const cookie = loginCookieHeader(address);
      const response = await trialFetch(address, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), ...(cookie ? { headers: { cookie } } : {}) });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        address = new URL(location, address).href;
        continue;
      }
      const length = Number(response.headers.get("content-length"));
      const modified = Date.parse(response.headers.get("last-modified") ?? "");
      return {
        bytes: response.ok && Number.isFinite(length) && length > 0 ? length : null,
        lastModified: response.ok && Number.isFinite(modified) ? new Date(modified).toISOString() : null,
        contentType: response.headers.get("content-type"),
        status: response.status,
      };
    }
    return { ...nothing, notAsked: "te veel doorverwijzingen" };
  } catch (error) {
    return { ...nothing, notAsked: `de server gaf geen antwoord op de vraag naar grootte en datum: ${((error as Error).message ?? String(error)).split("\n")[0]!.slice(0, 100)}` };
  }
}

/** Whether a `Content-Type` says HTML: only such an answer is a page. */
export const isHtml = (contentType: string | null): boolean => /^\s*(text\/html|application\/xhtml\+xml)\s*(;|$)/i.test(contentType ?? "");

/** What a visitor finds at the anchor the browser landed on; undefined when the address has no anchor. */
async function anchorLanding(page: Page, finalUrl: string): Promise<AnchorLanding | undefined> {
  const hash = new URL(finalUrl).hash.slice(1);
  if (!hash) return undefined;
  let id = hash;
  try {
    id = decodeURIComponent(hash);
  } catch {
    // An anchor that is no valid percent-encoding is looked up as it stands, as the browser does.
  }
  return page.evaluate((id) => {
    const loep = (window as unknown as { __loep: Record<string, (...args: unknown[]) => unknown> }).__loep;
    // As the browser looks for the target of an anchor: an element with that id, else a link with that name.
    const target = document.getElementById(id) ?? document.querySelector(`a[name="${CSS.escape(id)}"]`);
    const active = loep.deepActiveElement!() as Element | null;
    const focused = target !== null && active !== null && active !== document.body && (active === target || target.contains(active));
    const state = focused ? (loep.focusState!() as { inViewport: boolean; coveredBy: string[] | null } | null) : null;
    return { id, found: target !== null, focused, inViewport: state ? state.inViewport : null, coveredBy: state?.coveredBy ? state.coveredBy.join(" >>> ") : null };
  }, id);
}

type Inspected = Omit<InventoryPage, "foundVia" | "slug"> & { links: string[]; frames: string[]; snapshot: string; html: string; linksWithText: Anchor[]; contentType: string | null; searchText: string | null; landed: string; asksLogin: boolean };

/**
 * A page as the browser shows it, or the kind of document the server sent instead of HTML.
 * `offered`: a link offers the address as a download; then anything but HTML is a document.
 */
async function inspect(page: Page, url: string, mayBeDocument: boolean, offered: boolean, origins: readonly string[]): Promise<Inspected | { document: DocumentKind } | { leftOut: string }> {
  const began = performance.now();
  const loaded = await loadPage(page, url);
  const loadMs = Math.round(performance.now() - began);
  // A browser shows plain text as a page of its own, a bare `<pre>` without language or title. It is a document, not a page.
  const sent = mayBeDocument ? kindOfContentType(loaded.contentType) : null;
  if (sent) return { document: sent };
  if (mayBeDocument && offered && loaded.contentType !== null && !isHtml(loaded.contentType)) return { document: "other" };
  // A feed or data, which the browser shows as text or a tree: no page a visitor reads, and nothing to judge as one.
  // Only when the server gave it as an answer: an error in another form says nothing about the page.
  if (mayBeDocument && loaded.status !== null && loaded.status < 400 && loaded.contentType !== null && !isHtml(loaded.contentType)) return { leftOut: notHtmlReason(loaded.contentType) };
  const anchor = loaded.finalUrl !== url ? await anchorLanding(page, loaded.finalUrl) : undefined;
  const html = await page.content();
  const result = await page.evaluate((own) => {
    const loep = (window as unknown as { __loep: Record<string, (...args: unknown[]) => unknown> }).__loep;
    const facts = loep.collectFacts!() as { title: string; lang: string | null; counts: Record<string, unknown>; links: unknown[]; controls: unknown[] };
    return {
      title: facts.title,
      lang: facts.lang,
      counts: facts.counts,
      operable: { links: facts.links.length, controls: facts.controls.length },
      template: loep.templateSignature!() as string,
      snapshot: loep.contentSnapshot!() as string,
      links: loep.sameOriginLinks!(own) as string[],
      asksLogin: (loep.deepQueryAll as unknown as (selector: string) => Element[])("input[type=password],input[autocomplete~=username]").some((field) => field.checkVisibility()),
      frames: loep.frameSources!() as string[],
      breakpoints: loep.layoutBreakpoints!() as number[],
      words: (loep.flatText as unknown as (node: Node) => string[])((loep.deepQueryAll as unknown as (selector: string) => Element[])("main,[role=main]")[0] ?? document.body)
        .join(" ")
        .split(/\s+/)
        .filter(Boolean).length,
      // The text the search term is chosen from: the main region, or the body without its header, navigation and footer.
      // A page with a search field in its main region is the search page or its results: its text is about searching, not about the site.
      searchText: (() => {
        const flat = loep.flatText as unknown as (node: Node, parts?: string[]) => string[];
        const main = (loep.deepQueryAll as unknown as (selector: string) => Element[])("main,[role=main]")[0];
        const searchField = "input[type=search],[role=search],[role=searchbox]";
        if (main) return main.querySelector(searchField) ? null : flat(main).join(" ");
        // Without a main region a search box outside the header is common, on every page: it is left out like the header.
        const chrome = "header,nav,footer,[role=banner],[role=navigation],[role=contentinfo],[role=search],form:has(input[type=search])";
        const parts: string[] = [];
        const walk = (node: Node): void => {
          for (const child of node.childNodes) {
            if (child instanceof Element && child.matches(chrome)) continue;
            if (child instanceof Element && child.querySelector(chrome)) walk(child);
            else flat(child, parts);
          }
        };
        walk(document.body);
        return parts.join(" ");
      })(),
    };
  }, [...origins]);
  const landing = landingAddress(url, loaded.finalUrl);
  return {
    url,
    // A redirect that only added a query lands where the address itself does once the query is left out: nothing to record.
    ...(landing !== url ? { finalUrl: landing } : {}),
    ...(anchor ? { anchor } : {}),
    status: loaded.status,
    title: result.title,
    lang: result.lang,
    templateHash: sha256(result.template).slice(0, 12),
    contentHash: sha256(result.snapshot),
    counts: result.counts,
    words: result.words,
    breakpoints: result.breakpoints,
    loadMs,
    ...(loaded.settle ? { settle: loaded.settle } : {}),
    operable: result.operable,
    links: result.links,
    landed: loaded.finalUrl,
    asksLogin: result.asksLogin,
    frames: result.frames,
    snapshot: result.snapshot,
    html,
    linksWithText: await linksWithText(page),
    contentType: loaded.contentType,
    searchText: result.searchText === null ? null : `${result.title} ${result.searchText}`,
  };
}

/** The pages of a site and what each of them is, found by its sitemap and by following links. */
export const inventory = (options: InventoryOptions): Promise<Inventory> => withPages(null, () => crawl(options));

async function crawl(options: InventoryOptions): Promise<Inventory> {
  const startedAt = stepStart();
  // The origins of the site: the one of the start address first, then each further one given (--also-origin).
  const origins = originsOfRun(options.baseUrl, options.alsoOrigins);
  const origin = origins[0]!;
  const ownOrigin = (url: string): boolean => origins.includes(new URL(url).origin);
  const start = normaliseUrl(options.baseUrl);
  // A site under a path of a shared host is that path: the inventory stays below it.
  const prefix = scopePrefix(start);
  // Parts of the site left out on purpose: never opened, only counted.
  const excludedPaths = excludedPathsOfRun(origins, options.excludePaths);
  const excludedFound = new Map<string, Set<string>>(excludedPaths.map((path) => [path, new Set<string>()]));
  const under = excludedBy(start, excludedPaths);
  if (under !== null) throw new Error(`het startadres ${start} ligt onder --exclude-path ${under}; kies een startadres dat bij het onderzoek hoort`);
  const chosen = options.chosenUrls?.map(normaliseUrl);
  // A page chosen on purpose that the evaluation cannot open is a mistake in the file, not a page to leave out in silence.
  for (const url of chosen ?? []) {
    if (!isInScope(url, origins, prefix)) throw new Error(`--chosen: ${url} hoort niet bij de site van dit onderzoek (${origins.join(", ")}${prefix !== `${origin}/` ? `, onder ${prefix}` : ""})`);
    const below = excludedBy(url, excludedPaths);
    if (below !== null) throw new Error(`--chosen: ${url} ligt onder --exclude-path ${below}`);
  }
  const listed = options.fixedUrls?.map(normaliseUrl);
  // A chosen page with a list is part of the list: nothing outside the list is visited then.
  const fixed = listed ? [...new Set([...listed, ...(chosen ?? [])])] : undefined;
  // A run with a login: the session a person left behind, and the page that person pointed at.
  const login = runLoginMark();
  if (login && login.origin !== origin) throw new Error(`de inlogsessie van deze run is voor ${login.origin}, niet voor ${origin}`);
  // Before any browser opens, once the origins passed their checks: a first inventory has no inventory.json yet, and every origin of the site is the site, not another party.
  announceSiteOrigins(options.out, origins);
  // The run is where a session of a login lives: whoever keeps the run in a repository does not commit it by accident.
  ignoreSecrets(options.out);
  // A second call with the same --out goes on where an interrupted one stopped, as long as nothing that decides its pages differs (#775).
  const delineation: InventoryDelineation = {
    baseUrl: start,
    origins: [...origins],
    maxPages: options.maxPages,
    fixedUrls: listed ?? null,
    chosenUrls: chosen ?? null,
    excludePaths: [...excludedPaths],
    navigationDelayMs: options.navigationDelayMs ?? null,
    loggedIn: login !== null,
  };
  const progressPath = join(options.out, PROGRESS_FILE);
  const earlier = await readProgress(options.out);
  const differs = earlier === null ? null : delineationDifferenceNl(earlier.delineation, delineation);
  if (differs !== null) {
    process.stderr.write(`inventory: de afbakening van deze map is anders dan bij de vorige aanroep (${differs}); de pagina's die er al staan tellen niet mee, en dit begint als een nieuwe inventaris\n`);
    rmSync(progressPath, { force: true });
  }
  // A call in which nothing loaded left nothing to go on from, and could not read the sitemap either: that one starts again.
  const resume = differs === null && (earlier === null || earlier.pages.length > 0 || !earlier.finished) ? earlier : null;
  const silentBefore = unansweredBefore(differs === null ? earlier : null);
  const skippedBefore = (resume?.skipped ?? []).filter((entry) => !silentBefore.has(entry.url));
  for (const [path, urls] of resume?.excludedFound ?? []) if (excludedFound.has(path)) for (const url of urls) excludedFound.get(path)!.add(url);
  // Behind a login there is no sitemap to go by: the pages are found by following links with the session.
  const sitemap: string[] = [];
  if (resume === null && !fixed && !login) for (const each of origins) sitemap.push(...(await fetchSitemapUrls(each)).filter((url) => isInScope(url, origins, prefix)));
  // The sitemap of an earlier call was read then: a second call does not ask for it again.
  const sitemapUrls = resume?.sitemapUrls ?? sitemap.length;
  // The page for a missing address, asked for on every origin: each can have its own.
  // On the first origin it is asked under the path of the site: a host shared with other sites can answer for each of them.
  const missingPages = origins.map((each, index) => (index === 0 ? `${prefix}${NOT_FOUND_PATH.slice(1)}` : `${each}${NOT_FOUND_PATH}`));
  const notFoundProbe = missingPages[0]!;

  const foundVia = new Map<string, Set<string>>((resume?.foundVia ?? []).map(([url, via]) => [url, new Set(via)]));
  const note = (url: string, via: string): void => {
    if (!foundVia.has(url)) foundVia.set(url, new Set());
    foundVia.get(url)!.add(via);
  };
  // "url-list" and not "fixed-list": an inventory from before #898 marked a list as the sample itself, and `sample` still reads it that way.
  if (fixed) for (const url of fixed) note(url, "url-list");
  for (const url of chosen ?? []) note(url, "chosen");
  if (!fixed) {
    note(start, "start");
    if (login) note(normaliseUrl(login.landingUrl), "start");
    // Every further origin starts at its own start page.
    for (const each of origins.slice(1)) note(normaliseUrl(`${each}/`), "start");
    for (const url of sitemap) note(url, "sitemap");
    for (const probe of missingPages) note(probe, "404-probe");
  }
  // An earlier call that came to the end left its inventory: a second call answers with it and asks the site nothing.
  // An address below an excluded path was counted and never opened, so it counts as done here as well.
  const excludedSoFar = [...excludedFound.values()].flatMap((urls) => [...urls]);
  const visitedAlready = new Set<string>([...(resume?.pages ?? []).map((entry) => entry.url), ...skippedBefore.map((entry) => entry.url), ...(resume?.documents ?? []).map(([url]) => url), ...excludedSoFar]);
  if (resume !== null && resume.finished && [...foundVia.keys()].every((url) => visitedAlready.has(url)) && existsSync(join(options.out, "inventory.json"))) {
    process.stderr.write("inventory: alle pagina's van deze inventaris stonden er al; er is niets opnieuw opgevraagd. Een nieuwe inventaris begint in een nieuwe map\n");
    return readJson<Inventory>(join(options.out, "inventory.json"));
  }
  // A walk that goes on says what it took over; a complete inventory returns above and says that instead.
  if (resume !== null && resume.pages.length > 0) process.stderr.write(`inventory: ${resume.pages.length} pagina's uit de vorige aanroep overgenomen; het gaat verder met de wachtrij\n`);
  if (resume !== null && silentBefore.size > 0) process.stderr.write(`inventory: ${silentBefore.size} ${silentBefore.size === 1 ? "pagina gaf" : "pagina's gaven"} toen geen antwoord en ${silentBefore.size === 1 ? "wordt" : "worden"} opnieuw opgevraagd\n`);

  /** Whether the site answers at all, whatever it says: only then does asking again for its pages make sense. */
  const answers = (url: string): Promise<boolean> =>
    trialFetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(ANSWERS_AGAIN_MS) }).then(
      () => true,
      () => false,
    );

  const browser = await launchBrowser();
  const browserVersion = browser.version();
  const context = await openContext(browser);
  // A frame below an excluded path is not loaded with the page that embeds it: the loop counts its address.
  if (excludedPaths.length > 0) {
    await context.route("**/*", (route) => {
      const url = route.request().url();
      return route.request().isNavigationRequest() && !missingPages.includes(url) && excludedBy(url, excludedPaths) !== null ? route.fulfill({ status: 204, body: "" }) : route.fallback();
    });
  }
  // Reads of content from an origin outside the site by the page being inspected, per origin; null between pages.
  let readsOfPage: Map<string, number> | null = null;
  // A tab that counts those reads. A page that failed gets a fresh tab, which counts them too.
  const newTab = async (): Promise<Page> => {
    const tab = await openTab(context);
    tab.on("response", (response) => {
      if (readsOfPage === null) return;
      const elsewhere = contentReadOutside(response, origins);
      if (elsewhere !== null) readsOfPage.set(elsewhere, (readsOfPage.get(elsewhere) ?? 0) + 1);
    });
    return tab;
  };
  let page = await newTab();
  const readsOutside = new Map<string, { pages: Set<string>; requests: number }>((resume?.readsOutside ?? []).map(([each, known]) => [each, { pages: new Set(known.pages), requests: known.requests }]));
  /** Per page that is no embedded frame: the text the search term of the run is chosen from. */
  const searchTexts: SearchTermPage[] = [...(resume?.searchTexts ?? [])];

  const pages: InventoryPage[] = [...(resume?.pages ?? [])];
  const skipped: Inventory["skipped"] = [...skippedBefore];
  // A page an earlier call already visited or ruled out is no candidate again; a document it found is no page.
  const done = new Set<string>([...pages.map((entry) => entry.url), ...skipped.map((entry) => entry.url), ...(resume?.documents ?? []).map(([url]) => url), ...excludedSoFar]);
  // A site on the internet that embeds a window on this machine or a local network points into the network of whoever runs loep: that window is not visited and not in the scope.
  const privateFrames = new Set<string>(resume?.privateFrames ?? []);
  const noteFrame = (url: string, on: string): void => {
    if (!privateFromPublicSite(url, origins)) return note(url, `iframe:${on}`);
    if (privateFrames.has(url)) return;
    privateFrames.add(url);
    skipped.push({ url, reason: PRIVATE_FRAME_REASON });
    process.stderr.write(`inventory: ingesloten venster op een lokaal of privé-adres niet opgenomen en buiten de scope: ${url} (op ${on})\n`);
  };
  // Documents: found by a link or in the sitemap, never loaded here. A kind of null is decided by what the server says it sends.
  const documents = new Map<string, DocumentKind | null>(resume?.documents ?? []);
  const elsewhere = new Map<string, DocumentKind>(resume?.elsewhere ?? []);
  const noteDocument = (url: string, kind: DocumentKind | null): void => {
    if (!documents.get(url)) documents.set(url, kind);
  };
  // Every link to an origin of the site with the pages it stands on: a document's `linkedFrom` is taken from it once all pages are known.
  const linksTo = new Map<string, InventoryDocument["linkedFrom"]>(resume?.linksTo ?? []);
  // Addresses a link offers as a download (the `download` attribute): documents of any kind but HTML, which stays a page.
  const downloads = new Set<string>(resume?.downloads ?? []);
  // What the server said each page was, to tell a page from a download once every link is known.
  const pageTypes = new Map<string, string | null>(resume?.pageTypes ?? []);
  /** Addresses without a telling extension that turned out to be a document when the browser could not show them. */
  const probedAsDocument = new Map<string, DocumentProbe>(resume?.probedAsDocument ?? []);
  // HEAD requests during the crawl: for an address the browser could not show, or one a link offers as a download.
  let failedLoadsProbed = resume?.failedLoadsProbed ?? 0;
  const logoutLinks = new Set<string>(resume?.logoutLinks ?? []);
  // Pages visited per part of the site: the next address comes from the part with the fewest (see nextAddress).
  // The counts of an earlier call are taken over as they were: a candidate marks the places where a number is no
  // year, and rebuilding them from the pages alone gives another order (#775).
  const visited = new Map<string, number>(resume?.visited ?? []);
  // What gave no answer in this call, and what the earlier calls say about it.
  const silent = new Set<string>();
  const callsSilent = (url: string): number => (silentBefore.get(url) ?? 0) + 1;
  /** Asked for before, in this call or an earlier one: such an address is counted once in the order of the walk. */
  const askedBefore = new Set<string>(silentBefore.keys());
  // Only a finished inventory may answer a second call: until inventory.json is written, the one in the map may be of an earlier run.
  let finished = false;
  /** What the walk holds, as the file a second call reads when this one is interrupted before its end (#775). */
  const save = async (): Promise<void> => {
    await writeJson(progressPath, {
      format: PROGRESS_FORMAT,
      delineation,
      sitemapUrls,
      foundVia: [...foundVia].map(([url, via]) => [url, [...via]]),
      pages,
      skipped,
      documents: [...documents],
      elsewhere: [...elsewhere],
      downloads: [...downloads],
      linksTo: [...linksTo],
      pageTypes: [...pageTypes],
      probedAsDocument: [...probedAsDocument],
      logoutLinks: [...logoutLinks],
      readsOutside: [...readsOutside].map(([each, known]) => [each, { pages: [...known.pages], requests: known.requests }]),
      searchTexts,
      excludedFound: [...excludedFound].map(([path, urls]) => [path, [...urls]]),
      privateFrames: [...privateFrames],
      failedLoadsProbed,
      visited: [...visited],
      finished,
      unanswered: [...silent].map((url) => [url, callsSilent(url)]),
    } satisfies InventoryProgress);
  };
  let siteAnswers = false;
  try {
    await confirmLogin(browser);
    let limitReached = false;
    const pace = options.noAnswer ?? NO_ANSWER_PACE;
    /** The round of asking again the walk is in, and whether a page loaded in it: a round that brought pages is followed by another. */
    let round = 0;
    let loadedInRound = false;
    /** Once a page gave no answer and was asked for again, the walk keeps this much time between two pages. */
    let slower = false;
    /**
     * Put the pages that gave no answer back in the queue, once the site answers again. False when there are none, when
     * the site stays silent, or when it answered and none of them loaded: more of the same would bring nothing.
     */
    const askAgain = async (): Promise<boolean> => {
      if (loadedInRound) round = 0;
      else if (slower) return false;
      loadedInRound = false;
      // A window of another party gets one more chance; whether that party answers says nothing about the site.
      const again = [...silent].filter((url) => ownOrigin(url) || !askedBefore.has(url));
      for (const url of silent) askedBefore.add(url);
      if (again.length === 0) return false;
      // A site of which no page loaded at all is most likely down or mistyped: one more try, and whoever started this hears it soon.
      while (round < (pages.length === 0 ? 1 : pace.waitsMs.length)) {
        const waitMs = pace.waitsMs[round++]!;
        process.stderr.write(`inventory: ${again.length} ${again.length === 1 ? "pagina gaf" : "pagina's gaven"} geen antwoord; over ${Math.ceil(waitMs / 1000)} s nog een keer, in een rustiger tempo\n`);
        await new Promise((done) => setTimeout(done, waitMs));
        if (!(await answers(start))) continue;
        slower = true;
        for (const url of again) {
          done.delete(url);
          silent.delete(url);
          skipped.splice(skipped.findIndex((entry) => entry.url === url), 1);
        }
        return true;
      }
      return false;
    };
    for (;;) {
      // Before the next page: an interruption costs the page it was on, not the ones before it.
      await save();
      let open = [...foundVia.keys()].filter((url) => !done.has(url));
      // The chosen addresses go first, then the listed ones; a frame or a link found on them must not take their place under the limit.
      if (chosen && open.some((url) => chosen.includes(url))) open = open.filter((url) => chosen.includes(url));
      else if (fixed && open.some((url) => fixed.includes(url))) open = open.filter((url) => fixed.includes(url));
      // Once the limit is reached, what is left is only sorted out (documents, skipped), and the order no longer matters.
      const next = pages.length >= options.maxPages ? open.sort()[0] : nextAddress(open, visited, origins);
      if (next === undefined) {
        if (await askAgain()) continue;
        break;
      }
      done.add(next);
      // Below an excluded path: counted, never asked for. The page for a missing address is asked for wherever it falls.
      const excluded = missingPages.includes(next) ? null : excludedBy(next, excludedPaths);
      if (excluded !== null) {
        excludedFound.get(excluded)!.add(next);
        continue;
      }
      // A link that logs out is never followed: it would end the session for every page after it.
      if (login && (logoutLinks.has(next) || isLogout({ href: next }))) {
        logoutLinks.add(next);
        skipped.push({ url: next, reason: "logs out: not followed" });
        continue;
      }
      const kind = documentKind(next);
      if (kind) {
        noteDocument(next, kind);
        continue;
      }
      // A picture file a link with text leads to is already a document.
      if (documents.has(next)) continue;
      // Offered as a download: a document unless the server sends HTML. A type that stays unknown because nothing answered is a document too.
      if (downloads.has(next) && failedLoadsProbed++ < MAX_DOCUMENT_PROBES) {
        const probe = await probeDocument(next, origins);
        if (!isHtml(probe.contentType)) {
          noteDocument(next, kindOfContentType(probe.contentType));
          probedAsDocument.set(next, probe);
          continue;
        }
      }
      if (NON_PAGE.test(new URL(next).pathname)) {
        skipped.push({ url: next, reason: "not an HTML page" });
        continue;
      }
      if (pages.length >= options.maxPages) {
        if (!limitReached) process.stderr.write(`inventory: grens van ${options.maxPages} pagina's bereikt; de andere gevonden pagina's worden niet bezocht\n`);
        limitReached = true;
        skipped.push({ url: next, reason: pageLimitReason(options.maxPages) });
        continue;
      }
      if (slower) await new Promise((wait) => setTimeout(wait, pace.spacingMs));
      if (!askedBefore.has(next)) noteVisited(visited, next, origins);
      const reads = new Map<string, number>();
      try {
        const tab = page;
        readsOfPage = reads;
        const result = await withPages(PAGE_LIMITS_MS.inventory, () => inspect(tab, next, !missingPages.includes(next), downloads.has(next), origins), tab).finally(() => {
          readsOfPage = null;
        });
        if ("document" in result) {
          noteDocument(next, result.document);
          continue;
        }
        if ("leftOut" in result) {
          skipped.push({ url: next, reason: result.leftOut });
          continue;
        }
        // The start address, an address somebody chose, and in a run with a login every page stay in: there the screen is meant.
        const loginReason = next === start || login || !ownOrigin(next) || fixed?.includes(next) || chosen?.includes(next) ? null : loginScreenReason(next, result.landed, result.asksLogin, origins.map((each) => new URL(each).hostname));
        if (loginReason !== null) {
          skipped.push({ url: next, reason: loginReason });
          continue;
        }
        // A redirect that lands below an excluded path: what is there stays out of the run, as the address itself would have.
        const landedIn = result.finalUrl === undefined ? null : excludedBy(result.finalUrl, excludedPaths);
        if (landedIn !== null) {
          excludedFound.get(landedIn)!.add(normaliseUrl(result.finalUrl!));
          continue;
        }
        const slug = slugForUrl(next);
        await writeFileAtomic(join(options.out, "pages", slug, "snapshot.txt"), result.snapshot);
        await writeFileAtomic(join(options.out, "pages", slug, "page.html"), result.html);
        const { links, frames, snapshot: _snapshot, html: _html, linksWithText: anchors, contentType, searchText, landed: _landed, asksLogin: _asksLogin, ...record } = result;
        pageTypes.set(next, contentType);
        for (const anchor of login ? anchors.filter(isLogout) : []) {
          logoutLinks.add(normaliseUrl(anchor.href));
          noteLogoutUrl(anchor.href);
        }
        for (const anchor of anchors) {
          const linked = linkedDocumentKind(anchor);
          if (!isInScope(anchor.href, origins, prefix)) {
            if (linked) elsewhere.set(anchor.href, linked);
            continue;
          }
          const target = normaliseUrl(anchor.href);
          // A link below an excluded path is no document of the run either: the loop counts it when the link is followed.
          if (excludedBy(target, excludedPaths) !== null) continue;
          if (linked) noteDocument(target, linked);
          // A browser honours `download` only on its own origin; there it makes the target a file to save, not a page.
          if (anchor.download !== null) downloads.add(target);
          const from = linksTo.get(target) ?? [];
          if (!from.some((link) => link.page === next && link.text === anchor.text)) from.push({ page: next, text: anchor.text, ...(anchor.download !== null ? { download: anchor.download } : {}) });
          linksTo.set(target, from);
        }
        const via = [...foundVia.get(next)!].sort();
        pages.push({ ...record, slug, foundVia: via });
        loadedInRound ||= slower;
        // An embedded frame is evaluated as a page of its own, but its own links are not followed.
        const embedded = via.every((entry) => entry.startsWith("iframe:"));
        // A frame opened on its own is no page of the site: what it reads elsewhere it may read in a session too.
        if (!embedded) {
          if (searchText !== null) searchTexts.push({ text: searchText, status: record.status });
          for (const [elsewhere, count] of reads) {
            const known = readsOutside.get(elsewhere) ?? { pages: new Set<string>(), requests: 0 };
            known.pages.add(next);
            known.requests += count;
            readsOutside.set(elsewhere, known);
          }
        }
        // As with links, Chromium accepts some frame addresses that Node's URL rejects: only that frame is left out (#342).
        if (!embedded) for (const frame of frames) if (URL.canParse(frame)) noteFrame(normaliseUrl(frame), next);
        if (!fixed && !embedded && !missingPages.includes(next)) for (const link of linksToFollow(links, origins, next === start, prefix)) note(normaliseUrl(link), "link");
        process.stderr.write(`inventory ${pages.length} ${next}\n`);
      } catch (error) {
        if (error instanceof LoginExpired) throw error;
        // A page that failed may still keep its tab busy: the next page gets a fresh one.
        await page.close().catch(() => undefined);
        page = await newTab();
        // A download behind an address without an extension: the browser cannot show it, the server says what it is.
        // A connection that was refused says nothing about what is there: asking the server for a type would only use up the probes.
        const reason = (error as Error).message.split("\n")[0]!;
        const probe = ownOrigin(next) && !NO_ANSWER.test(reason) && failedLoadsProbed++ < MAX_DOCUMENT_PROBES ? await probeDocument(next, origins) : null;
        const probedKind = kindOfContentType(probe?.contentType ?? null);
        if (probe && (probedKind || (downloads.has(next) && !isHtml(probe.contentType)))) {
          noteDocument(next, probedKind);
          probedAsDocument.set(next, probe);
        } else if (ownOrigin(next) && startedDownload((error as Error).message)) {
          // The browser saved it as a file: a document whatever type the server names, also without a link that offers it for download.
          noteDocument(next, probedKind);
          if (probe) probedAsDocument.set(next, probe);
        } else {
          skipped.push({ url: next, reason: `${FAILED_TO_LOAD}${reason}` });
          if (gaveNoAnswer(reason)) silent.add(next);
        }
      }
    }
    await confirmLogin(browser);
    siteAnswers = silent.size > 0 && (await answers(start));
  } finally {
    await browser.close();
  }

  // A download that was visited as a page before the link that offers it was seen (from the sitemap, say) is a document all the same, unless it is HTML.
  const sentOtherThanHtml = (url: string): boolean => {
    const type = pageTypes.get(url) ?? null;
    return type !== null && !isHtml(type);
  };
  for (const entry of pages.filter((candidate) => downloads.has(candidate.url) && sentOtherThanHtml(candidate.url))) {
    noteDocument(entry.url, documentKind(entry.url));
    pages.splice(pages.indexOf(entry), 1);
  }

  // A picture file skipped where only a thumbnail led to it is a document all the same when a link with text on a later page leads to it.
  for (let index = skipped.length - 1; index >= 0; index--) if (documents.has(skipped[index]!.url)) skipped.splice(index, 1);

  const totals: Record<string, number> = {};
  for (const entry of pages) {
    for (const [key, value] of Object.entries(entry.counts)) {
      if (typeof value === "number") totals[key] = (totals[key] ?? 0) + value;
    }
  }

  const found: InventoryDocument[] = [];
  let probes = 0;
  for (const [url, kind] of [...documents.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const { redirectsTo, ...probe }: DocumentProbe = probedAsDocument.get(url) ?? (probes++ < MAX_DOCUMENT_PROBES ? await probeDocument(url, origins) : { bytes: null, lastModified: null, contentType: null, status: null, notAsked: `meer dan ${MAX_DOCUMENT_PROBES} documenten: grootte en datum zijn alleen van de eerste ${MAX_DOCUMENT_PROBES} gevraagd` });
    // An address that redirects to a host outside the site, such as a security.txt kept elsewhere, is a document on another origin: counted, never fetched.
    if (redirectsTo !== undefined) {
      elsewhere.set(url, kind ?? documentKind(redirectsTo) ?? "other");
      continue;
    }
    const linkedFrom = [...(linksTo.get(url) ?? [])].sort((a, b) => a.page.localeCompare(b.page) || a.text.localeCompare(b.text));
    // A download whose address and answer name no kind the toolbox knows is counted all the same.
    found.push({ url, kind: kind ?? kindOfContentType(probe.contentType) ?? "other", slug: slugForUrl(url), linkedFrom, ...probe });
  }
  const documentTotals: DocumentTotals = { onSite: found.length, byKind: countByKind(found), elsewhere: elsewhere.size, elsewhereByKind: countByKind([...elsewhere.values()].map((kind) => ({ kind }))) };

  // A session lets through every host of the site and of a page in the inventory, whatever the port: only what lies outside that is refused.
  const runHosts = new Set([...origins, ...pages.map((entry) => entry.url)].map((url) => new URL(url).hostname));
  const readsOutsideRun: ReadOutsideRun[] = [...readsOutside]
    .filter(([elsewhere]) => !runHosts.has(new URL(elsewhere).hostname))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([elsewhere, known]) => ({ origin: elsewhere, pages: [...known.pages].sort(), requests: known.requests }));

  // A page that stayed silent twice while the site answers is a page the site does not serve; the gate names it as not loaded.
  const unanswered = [...silent].filter((url) => ownOrigin(url) && !missingPages.includes(url) && (!siteAnswers || callsSilent(url) < 2)).sort();
  const result: Inventory = {
    baseUrl: start,
    origin,
    origins,
    sitemapUrls,
    notFoundProbe,
    notFoundProbes: missingPages,
    pages: pages.sort((a, b) => a.url.localeCompare(b.url)),
    skipped: skipped.sort((a, b) => a.url.localeCompare(b.url)),
    totals,
    ...(options.vendor ? { vendor: options.vendor } : {}),
    documents: found,
    documentTotals,
    ...(login ? { logoutLinks: [...logoutLinks].sort() } : {}),
    readsOutsideRun,
    ...(excludedPaths.length > 0 ? { excludedPaths: excludedPaths.map((path) => ({ path, found: excludedFound.get(path)!.size })) } : {}),
    ...(unanswered.length > 0 ? { unanswered } : {}),
  };
  for (const each of result.excludedPaths ?? []) process.stderr.write(`inventory: ${each.found} ${each.found === 1 ? "adres" : "adressen"} onder ${each.path} (--exclude-path) niet geopend\n`);
  const [searchTerm, ...alternatives] = rankSearchTerms(searchTexts, origins.map((each) => new URL(each).hostname));
  if (searchTerm !== undefined) result.searchTerm = searchTerm;
  if (alternatives.length > 0) result.searchTermAlternatives = alternatives;
  await writeJson(join(options.out, "inventory.json"), result);
  // The inventory is in the map: the file that says how far the walk came may say so from now on.
  finished = true;
  await save();
  await writeManifest(options.out, { command: "inventory", startedAt, baseUrl: start, maxPages: options.maxPages, fixedUrls: fixed?.length ?? null, ...(chosen ? { chosenUrls: chosen.length } : {}), ...(resume !== null ? { resumedPages: resume.pages.length } : {}), ...(origins.length > 1 ? { alsoOrigins: origins.slice(1) } : {}), ...(excludedPaths.length > 0 ? { excludedPaths } : {}), ...(login ? { loggedIn: true } : {}) }, browserVersion);
  return result;
}
