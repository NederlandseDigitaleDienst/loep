import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { noteTimelineWait, timelineBound } from "../lib/timeline.ts";
import { join } from "node:path";
import type { BrowserContext, CDPSession, Frame, Page, Request, Route } from "playwright";
import { answeredByCloudflare, bodyOf, environmentFollow, environmentReadOf, fixedReadOf, fulfillAnswer, opensNoConnection, markRefused, PAUSE_IN_PAGE_SECONDS, passOn, proceed, sendOrReplay, setReadSite, setTestEnvironment } from "../browser/session.ts";
import { pictureTurn } from "../browser/pictures.ts";
import { LOCAL_ONLY_ENV, REFUSED_HEADER, REFUSED_STATUS, requireBoundary, shieldedFetch, shieldOf } from "../browser/boundary.ts";
import { REFUSED_ANSWER } from "../browser/onward.ts";
import { holdsConnection, holdsFrame } from "../browser/hold.ts";
import { socketWantedBy, WORKER_SOCKET_NL } from "../browser/workers.ts";
import { readJson } from "../lib/canonical.ts";
import { mailboxForRun, ownRegistration, readMailboxState } from "../lib/mailbox.ts";
import { maskFile, shieldForRun } from "../lib/secrets.ts";
import { isChallenge } from "../lib/challenge.ts";
import { excludedBy, notFoundProbes, privateFromPublicSite, scopeHost, scopeHostOf, scopePrefix, siteOrigins, WEB_SCHEMES } from "../lib/origins.ts";
import { declaredWithLogin, IDLE_SESSION_FILE, LOGIN_SESSION_FILE, loginCookieHeader, logsOut, siteOriginsOfRun } from "../lib/login.ts";
import { fixedReadRefusalNl, onFixedOrigin, onReadOrigin, pathOf, readDecision, readRuleFor, type ReadRequest } from "../lib/reads.ts";
import { searchServicesOf, type SearchServiceId } from "../lib/searchbody.ts";
import { SEARCH_FALLBACK, SEARCH_NONE } from "../lib/searchterm.ts";
import { searchTermForRun, searchTermsForRun } from "../lib/sitemodel.ts";
import { OriginBlocked, REFUSAL_STATUSES, refusalNl, type Blockade, type BlockadeEntry } from "./blockade.ts";
import { playRecording, replayNl, socketRecordings, type PassedReplay, type Recorder } from "../lib/recordings.ts";
import { claimLinkInTurn, isLocalHost, isThisMachine, isWriteOrigin, runWrites, sendDeadlineOf, testEnvironmentsForRun, SocketFrames, writeAccess, writesForRun, type PassedWrite, type WriteAccess } from "../lib/writes.ts";
import { noAnswerCode } from "../lib/no-answer.ts";

/** Limits of the process that holds the browser; set once, when it starts. */
export interface DaemonLimits {
  /** Sessions that may be open at the same time. */
  maxSessions: number;
  /** Shortest time between two navigations to the same host, across all sessions. */
  navigationDelayMs: number;
  /** Longest a single command may take before the page is discarded. */
  commandTimeoutMs: number;
  /** The process stops by itself after this long without a command. */
  idleTimeoutMs: number;
  /** Whether methods may start WebKit and Firefox next to Chromium. Each second browser loads the pages of the site once more. */
  secondBrowsers: boolean;
}

/** Budget of one session. */
export interface SessionLimits {
  maxCommands: number;
  maxMinutes: number;
}

// The workflow of the harness starts one agent fewer at a time than `maxSessions`: the last place is the session of whoever leads the audit. A test holds the two together.
export const DEFAULT_DAEMON_LIMITS: DaemonLimits = { maxSessions: 4, navigationDelayMs: 1000, commandTimeoutMs: 90_000, idleTimeoutMs: 30 * 60_000, secondBrowsers: true };
export const DEFAULT_SESSION_LIMITS: SessionLimits = { maxCommands: 300, maxMinutes: 45 };

export interface Scope {
  /** Hosts a session may navigate to and send requests to. */
  hosts: string[];
  /**
   * The hosts of the site itself: its origins, the address of `--scope` and the hosts of `--allow-host`, which the run
   * added on purpose. Not a window of another party that the inventory found, though it is in `hosts`. Only a request
   * to one of these goes without asking whether it carries a secret of the run (see `onSite`). Absent: no host is.
   */
  siteHosts?: string[];
  /** Start URL of the run; relative page addresses are resolved against it. */
  baseUrl: string | null;
  /** The run, when there is one: a run with secrets has a boundary around every context. */
  runDir?: string;
  /** Origins of another party that a personal link from a mail may lead through (see `throughParty`). */
  linkOrigins?: string[];
  /**
   * When false, stylesheets, scripts, images, fonts and media may still be fetched from other
   * hosts, as in the sweep: without them the page is not the page a visitor sees. When true, nothing leaves the scope.
   */
  strict: boolean;
  /**
   * The path the site lives under on its first origin, when that is not the root (`https://host/team/site/`):
   * a host shared with other sites. A page outside it is another site, so a session does not open it.
   */
  sitePath?: string;
  /** The addresses the inventory asked for to see the page for a missing address: an older run asked for it on the root, outside `sitePath`. */
  notFoundProbes?: string[];
  /** The parts of the site the run leaves out (`inventory --exclude-path`): a session opens no page below one. Absent: none. */
  excludedPaths?: string[];
  /**
   * The origins of a test environment that may be written to, when the run was given
   * that at inventory. Absent or null: every write is refused, as on any live site.
   */
  writes?: WriteAccess | null;
}

/** What of an inventory decides the hosts of the scope. */
type ScopeInventory = { origin: string; origins?: string[]; pages: { url: string }[]; excludedPaths?: { path: string }[] };

/** The excluded paths of the run, as the scope holds them; none in a run without them. */
const excludedPathsOf = (inventory: ScopeInventory): string[] => (inventory.excludedPaths ?? []).map((each) => each.path);

/** The hosts of the scope that the inventory sets: every origin of the site, also one where no page was found, and every host of a page it recorded. */
function inventoryHosts(inventory: ScopeInventory): string[] {
  const origins = siteOrigins(inventory);
  const hosts = new Set(originHosts(inventory));
  for (const page of inventory.pages) {
    const url = new URL(page.url);
    if (WEB_SCHEMES.includes(url.protocol) && !privateFromPublicSite(page.url, origins)) hosts.add(scopeHost(url));
  }
  return [...hosts].sort();
}

/** The hosts of the origins of the site, as the scope writes them: no host of a page that is a window of another party. */
const originHosts = (inventory: ScopeInventory): string[] => siteOrigins(inventory).map((origin) => scopeHost(new URL(origin)));

/** Whether an address is on a host of the site itself (`Scope.siteHosts`), not merely in the scope as a window of another party is. */
export const onSite = (scope: Pick<Scope, "siteHosts">, url: string): boolean => inScope({ hosts: scope.siteHosts ?? [] }, url);

/** The scope of the run for the commands of the sweep in this process (see `setRunScope`); null outside a run. */
let sweepScope: Pick<Scope, "hosts" | "siteHosts" | "runDir" | "excludedPaths" | "notFoundProbes"> | null = null;

/**
 * Give the commands of the sweep in this process the scope of the run, as a session without
 * `--strict` has it: the hosts the inventory set, without the ones a session adds with `--allow-host`.
 * The sweep uses it to tell a stylesheet or script of the site that did not arrive (see `watchNotLoaded`),
 * and to keep a secret of the run off a host outside it (see `secretLeavesRunNl`).
 * Without an inventory there is no scope; null takes it away.
 */
export function setRunScope(runDir: string | null): void {
  const path = runDir === null ? null : join(runDir, "inventory.json");
  const inventory = path !== null && existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as ScopeInventory) : null;
  const excludedPaths = inventory ? excludedPathsOf(inventory) : [];
  sweepScope = inventory ? { hosts: inventoryHosts(inventory), siteHosts: originHosts(inventory), runDir: runDir!, ...(excludedPaths.length > 0 ? { excludedPaths, notFoundProbes: notFoundProbes(inventory as ScopeInventory & { notFoundProbe: string }) } : {}) } : null;
}

export const runScope = (): Pick<Scope, "hosts" | "siteHosts" | "runDir" | "excludedPaths" | "notFoundProbes"> | null => sweepScope;

/** The hosts of the site of a run as a scope names them. */
export function siteHostsOfRun(runDir: string | undefined, also: readonly string[] = []): string[] {
  if (runDir === undefined) return [];
  return [...new Set([...siteOriginsOfRun(runDir), ...also].map((origin) => scopeHost(new URL(origin))))];
}

/**
 * The scope of a run with a login where the sweep has none: the inventory, the check whether the login holds and the
 * dry run of the login. The site of the inventory (or as a command announced it before) and the site of the login are the
 * scope: a secret of the run, an authorization header or a token stays off every other host, whatever the method, as in the sweep.
 */
export function loginScopeOf(runDir: string, loginOrigin: string | null): Pick<Scope, "hosts" | "siteHosts" | "runDir" | "excludedPaths" | "notFoundProbes"> | null {
  const hosts = siteHostsOfRun(runDir, loginOrigin ? [loginOrigin] : []);
  if (hosts.length === 0) return null;
  return { hosts, siteHosts: hosts, runDir };
}

const AUTHORIZATION_OUTSIDE_NL = "het verzoek naar een host buiten de run droeg een authorization-header, zoals een inlogtoken; zoiets gaat nooit naar een andere partij";
const SECRET_OUTSIDE_NL = "het adres, een header, de body of een cookie van het verzoek naar een host buiten de run bevatte een geheim van de run, zoals een inlogtoken of een cookie van de site; zoiets gaat nooit naar een andere partij";
const TOKEN_OUTSIDE_NL = "in deze run is ingelogd, en het verzoek naar een host buiten de run droeg iets wat een inlogtoken kan zijn (een JWT, of een header met een naam als token of session); zoiets gaat nooit naar een andere partij";

/**
 * The name of a header that holds a token of a session, as sites name it (`x-auth-token`, `x-csrftoken`, `x-session-id`).
 * Not the name of a parameter of the query: a map service asks for its tiles with `token=` too.
 */
export const TOKEN_NAME = /token|session|jwt|csrf|xsrf|(?:^|[-_])auth(?:$|[-_])/i;
/** A JSON Web Token: two parts in base64url that each start with `{"`, and a signature. */
export const JWT = /eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]*/;

/** What `secretLeavesRunNl` reads of a request: one of the browser, or the next step of a redirect that the protocol session sees coming (`guardSecretRedirects`). */
export type SentRequest = Pick<Request, "url" | "method" | "headers" | "postData">;

/** Whether a run has a login: then the page can hold a token the site gave it after the login, which is in no register. */
const hasLogin = (runDir: string): boolean => existsSync(join(runDir, LOGIN_SESSION_FILE)) || existsSync(join(runDir, IDLE_SESSION_FILE));

/** Whether a run has a login or any other secret: then no fixed read that takes the text of the page along goes out (`FixedRead.publicOnly`). */
export const runHasSecrets = (runDir: string): boolean => hasLogin(runDir) || shieldForRun(runDir) !== null;

/**
 * Why a request to a host outside the run may not go, or null when it may: it carries an `authorization` header, or
 * its address, a header, its body or a cookie the browser holds for that address has a secret of the run in it, as
 * alias or as the value itself. A cookie the other party set itself stays its own (see `Shield.carriedTo`). In a run
 * with a login a token the page got from the site after it is in no register, so there a JWT anywhere, and a header
 * named for a token, count as well; a token of another shape in the query or the path is not recognized. Asked for
 * every request that leaves the hosts of the site: a read with GET, a rendering resource and a fixed read rule alike.
 * An origin a person declared a test environment together with the site of the login is the run (`declaredWithLogin`):
 * an app there sends its session to its own API on another host, with GET as with a write.
 * `url`: where the request goes when that is not its own address, as for the next step of a redirect that is fetched
 * or repeated with the headers, the body and the cookies the browser has for that address.
 */
export async function secretLeavesRunNl(context: BrowserContext, scope: Pick<Scope, "hosts" | "siteHosts" | "runDir">, request: SentRequest, url: string = request.url()): Promise<string | null> {
  if (scope.runDir !== undefined && declaredWithLogin(scope.runDir, url)) return null;
  const headers = request.headers();
  // A preflight asks whether the request with that header may follow: it is held back as that request would be.
  const preflight = (headers["access-control-request-headers"] ?? "").toLowerCase().split(",").map((name) => name.trim());
  if (Object.keys(headers).some((name) => name.toLowerCase() === "authorization") || preflight.includes("authorization")) return AUTHORIZATION_OUTSIDE_NL;
  if (scope.runDir === undefined) return null;
  const body = request.method() === "GET" || request.method() === "HEAD" ? null : bodyOf(request);
  const sent = [url, ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`), ...(body ? [body] : [])];
  if (hasLogin(scope.runDir)) {
    const names = [...Object.keys(headers), ...preflight];
    if (names.some((name) => TOKEN_NAME.test(name)) || sent.some((part) => JWT.test(part))) return TOKEN_OUTSIDE_NL;
  }
  const shield = shieldForRun(scope.runDir);
  if (!shield) return null;
  // The browser adds its cookies after the route, so they are asked of the context: a cookie of the site on its whole domain also reaches a host of that domain outside the run.
  const cookies = await context.cookies(url).catch(() => null); // empty: held back on the next line
  // Which cookies would go along is not known, so neither is whether a secret would.
  if (!cookies) return SECRET_OUTSIDE_NL;
  // A window of another party is in the scope, but it is that party: there a value only it may have stays its own.
  const site = scope.hosts.filter((host) => scope.siteHosts?.includes(host) || !inScope({ hosts: [host] }, url)).flatMap((host) => [`https://${host}/`, `http://${host}/`]);
  return shield.carriedTo(url, [...sent, ...cookies.map((cookie) => `${cookie.name}=${cookie.value}`)], site).length > 0 ? SECRET_OUTSIDE_NL : null;
}

/**
 * The hosts in scope for a run, each with its port when that is not 80 or 443 (`scopeHost`):
 * the site itself and every host that the inventory recorded as a page, which includes the
 * frames it found embedded. A frame on this machine or a local network counts only when the
 * site runs there too; an older inventory may still list one.
 */
export async function scopeForRun(runDir: string, extra: { scopeUrl?: string | undefined; allowHosts?: string[]; strict?: boolean }): Promise<Scope> {
  const hosts = new Set<string>((extra.allowHosts ?? []).map(scopeHostOf));
  // A host of `--allow-host` was added to the run on purpose, as the API of the site on a host of its own: it is the site's.
  const own = new Set<string>(hosts);
  let baseUrl: string | null = null;
  let sitePath: string | undefined;
  let probes: string[] = [];
  let excludedPaths: string[] = [];
  const inventoryPath = join(runDir, "inventory.json");
  if (existsSync(inventoryPath)) {
    const inventory = await readJson<ScopeInventory & { baseUrl: string; notFoundProbe: string; notFoundProbes?: string[] }>(inventoryPath);
    baseUrl = inventory.baseUrl;
    const origins = siteOrigins(inventory);
    if (scopePrefix(baseUrl) !== `${origins[0]}/`) {
      sitePath = scopePrefix(baseUrl);
      probes = notFoundProbes(inventory);
    }
    for (const host of inventoryHosts(inventory)) hosts.add(host);
    for (const host of originHosts(inventory)) own.add(host);
    excludedPaths = excludedPathsOf(inventory);
    // The page for a missing address is opened wherever it falls, as the inventory asked for it.
    if (excludedPaths.length > 0) probes = notFoundProbes(inventory);
  }
  if (extra.scopeUrl) {
    const url = new URL(extra.scopeUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`--scope "${extra.scopeUrl}" is geen adres met http:// of https://`);
    baseUrl ??= extra.scopeUrl;
    hosts.add(scopeHost(url));
    own.add(scopeHost(url));
  }
  if (hosts.size === 0) throw new Error("geen inventory.json in de run en geen --scope <url> opgegeven: onbekend welke site in scope is");
  const permission = writesForRun(runDir);
  const linkOrigins = mailboxForRun(runDir)?.linkOrigins;
  // Inside a command of the sweep the log names that command; a session names itself.
  const ambient = runWrites();
  const writes = permission ? (ambient?.origin === permission.origin ? ambient : writeAccess(runDir, permission, "session")) : null;
  return { hosts: [...hosts].sort(), siteHosts: [...own].sort(), baseUrl, runDir, strict: extra.strict ?? false, ...(sitePath ? { sitePath } : {}), ...(sitePath || excludedPaths.length > 0 ? { notFoundProbes: probes } : {}), ...(excludedPaths.length > 0 ? { excludedPaths } : {}), ...(writes ? { writes } : {}), ...(linkOrigins ? { linkOrigins } : {}) };
}

/**
 * The scope as an agent reads it. With `LOEP_BOUNDARY_LOCAL_ONLY=1` the boundary refuses every request
 * that leaves this machine, so a host elsewhere is in the scope of the run but cannot be reached: it
 * stands apart with the reason, or an agent keeps trying it.
 */
export function printedScope(hosts: readonly string[]): { scope: string[]; outsideThisMachine?: { hosts: string[]; noteNl: string } } {
  const far = process.env[LOCAL_ONLY_ENV] === "1" ? hosts.filter((host) => !isLocalHost(new URL(`http://${host}`).hostname)) : [];
  if (far.length === 0) return { scope: [...hosts] };
  return {
    scope: hosts.filter((host) => !far.includes(host)),
    outsideThisMachine: { hosts: far, noteNl: "deze adressen horen bij de run, maar deze run blijft op deze machine en elk verzoek daarheen wordt geweigerd. Opnieuw proberen helpt niet: leg wat daar staat vast als `proef werkte niet:`" },
  };
}

export interface Blocked {
  at: string;
  kind: "method" | "scope" | "socket" | "left-scope" | "logout" | "blockade" | "login" | "boundary";
  method: string;
  url: string;
  resourceType: string;
  /** For a request with a body: the search services whose question the body has the form of. Absent when none. */
  search?: SearchServiceId[];
  /** Why a request that a read request covered, or a write to the test environment, was held back. */
  reasonNl?: string;
  /** A write to the test environment that the budget for sending held back: because it was used up, because the sender had used its share, or because the previous write was too recent. */
  writeBudget?: "out" | "share" | "spacing";
  /** A redirect that was held back: where the page ends then says nothing about the site. A window on a page that is held back is no such thing. */
  redirect?: true;
}

const SOCKET_REFUSED_NL = "WebKit opent een socket op deze machine buiten de grens om: de socket is niet verbonden, en wat erover zou komen, is in WebKit niet gemeten";

/** Resource types a page needs to look the way it does. Fetched with GET only, also from hosts outside the scope unless the scope is strict. */
const RENDERING_TYPES = new Set(["stylesheet", "script", "image", "font", "media", "texttrack"]);
/**
 * Requests a script makes to read data. With GET or HEAD they may go to a host outside the scope,
 * unless the scope is strict, from the page as from an embedded window: a player fetches its stream
 * from its own servers, and a survey of another party its settings, the way they do for any visitor.
 * That host does not join the run: a session does not navigate there and sends it nothing that
 * can change something. The sweep lets the same reads through.
 */
// "other" is what a browser calls the scripts a worker loads with importScripts.
const READ_TYPES = new Set(["fetch", "xhr", "other"]);
const MAX_URL = 300;
/** How a browser says that a navigation was stopped on purpose (by the page, by the guard, by a new navigation); that is no failure of the site. */
const STOPPED = /ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|NS_BINDING_ABORTED|NS_ERROR_ABORT|cancelled/i;
/**
 * How a browser says that a connection broke off or gave no answer: what a busy server or network does one moment and not the
 * next. Anything else that fails a request (a content security policy, a refused type, a certificate, a host that does not
 * exist) fails it the same way for every visitor, and is the site as it is.
 */
export const CONNECTION_LOST = /ERR_(CONNECTION_(RESET|CLOSED|ABORTED|TIMED_OUT)|EMPTY_RESPONSE|TIMED_OUT|NETWORK_CHANGED|INTERNET_DISCONNECTED|SOCKET_NOT_CONNECTED|HTTP2_\w+|QUIC_\w+|INCOMPLETE_CHUNKED_ENCODING|CONTENT_LENGTH_MISMATCH)/;
/** What a server, or the gateway in front of it, answers while it has too much to do. Any other error status is taken as what the site answers every visitor. */
export const BUSY_STATUS = new Set([429, 502, 503, 504]);

export interface Guard {
  blocked: Blocked[];
  /** Requests for rendering resources, reads of data with GET or HEAD, embedded windows and sockets that went to a host outside the scope, per host. */
  outsideScopeLoaded: Record<string, number>;
  /** Writes that were let through to the test environment; absent until the first one. */
  passed?: PassedWrite[];
  /** Messages that were not sent but played from a recording of an earlier real send (see `socketRecordings`); absent until the first one. */
  replays?: (PassedReplay & { noteNl: string })[];
  /** Read requests of the site model that were let through, without their body; absent until the first one. */
  reads?: PassedRead[];
  /** Addresses of the sockets the page opened inside the scope: what the explorer compares to find the pattern of `sendsTo`. Absent until the first one. */
  sockets?: string[];
  /** Requests of Cloudflare's check whether the browser is a robot that were let through and would otherwise have been refused; absent until the first one. */
  challenges?: PassedChallenge[];
  /** True between two commands of the agent: what the page sends over a socket then, it sends by itself. Absent: an agent may be acting. */
  idle?: boolean;
  /** The session whose page this is, for its share of the budget for sending. Absent: the source the access to send was made for. */
  sender?: string;
  /**
   * Stylesheets and scripts on a host of the run that did not arrive because the connection broke off or gave no answer, or
   * because the server was too busy to answer (`BUSY_STATUS`): the page was drawn or ran without them. Not what the guard, the
   * page, a new navigation or a rule of the browser stopped, and not what the site does not have. Absent until the first one.
   */
  notLoaded?: NotLoaded[];
}

export interface NotLoaded {
  resourceType: string;
  url: string;
  error: string;
}

/** The requests the blockade of the run refused, with why: no failure of the connection, but the page does not get them all the same. */
const refusedByBlockade = new WeakMap<Request, string>();

/** A request the blockade refuses: a stylesheet or script among them is noted by `watchNotLoaded` as not arrived. Call before the route aborts it. */
export function noteRefusedByBlockade(request: Request, entry: BlockadeEntry): void {
  refusedByBlockade.set(request, entry.reason === "outage" ? "niet opgevraagd tijdens een storing van de site" : entry.reason === "429" ? "niet opgevraagd tijdens de pauze na een 429 van de site" : "niet opgevraagd tijdens de pauze na mislukte navigaties");
}

/**
 * Note every stylesheet and script on a host of the scope that does not arrive in a context because the connection broke off or
 * gave no answer, because the server was too busy (`BUSY_STATUS`), or because the blockade of the run did not ask for it (`noteRefusedByBlockade`). A stylesheet or script of the site itself that did not
 * arrive says the page is not the page a visitor gets: a failure of the connection, not of the site. The sweep watches its own
 * contexts with this too.
 */
export function watchNotLoaded(context: BrowserContext, scope: Pick<Scope, "hosts">, noted: (entry: NotLoaded) => void): void {
  const notLoaded = (request: Request, error: string): void => {
    const type = request.resourceType();
    if ((type !== "stylesheet" && type !== "script") || !inScope(scope, request.url())) return;
    noted({ resourceType: type, url: request.url().slice(0, MAX_URL), error: error.slice(0, 120) });
  };
  context.on("requestfailed", (request) => {
    const error = request.failure()?.errorText ?? "";
    const refused = refusedByBlockade.get(request);
    if (refused) notLoaded(request, refused);
    else if (CONNECTION_LOST.test(error)) notLoaded(request, error);
  });
  context.on("response", (response) => {
    if (BUSY_STATUS.has(response.status())) notLoaded(response.request(), `HTTP ${response.status()}`);
  });
}

export interface PassedChallenge {
  at: string;
  method: string;
  url: string;
}

export interface PassedRead {
  at: string;
  method: string;
  url: string;
  /** Id of the rule in the site model, or of the fixed rule of loep (`FixedRead`), that let it through. */
  rule: string;
  /** The search service the body was recognised as; absent for a fixed rule, which does not look at the body. */
  service?: SearchServiceId;
  /** A fixed rule of loep let it through, not one of the site model. */
  fixed?: true;
}

/** Whether an address is in the scope: http, https, ws or wss, on a host of the run with the same port. Any other scheme never is. */
export const inScope = (scope: Pick<Scope, "hosts">, url: string): boolean => {
  try {
    const parsed = new URL(url);
    return WEB_SCHEMES.includes(parsed.protocol) && scope.hosts.includes(scopeHost(parsed));
  } catch {
    return false;
  }
};

export const urlInScope = inScope;

/** Whether an address is a page of another site on the host the site shares: on its first origin, outside the path of the site. */
export const outsideSitePath = (scope: Pick<Scope, "sitePath" | "notFoundProbes">, url: string): boolean => {
  if (scope.sitePath === undefined || scope.notFoundProbes?.includes(url)) return false;
  try {
    const parsed = new URL(url);
    const prefix = new URL(scope.sitePath);
    const page = `${parsed.origin}${parsed.pathname}`;
    return parsed.origin === prefix.origin && !page.startsWith(scope.sitePath) && `${page}/` !== scope.sitePath;
  } catch {
    return false;
  }
};

/** Why a page may not be opened because it lies below a part of the site the run leaves out, or null when it may (see `Scope.excludedPaths`). */
export const excludedPageNl = (scope: Pick<Scope, "excludedPaths" | "notFoundProbes">, url: string): string | null => {
  const path = scope.notFoundProbes?.includes(url) ? null : excludedBy(url, scope.excludedPaths ?? []);
  return path === null ? null : `buiten de afbakening: dit adres ligt onder ${path}, dat bij het begin van het onderzoek is uitgesloten (inventory --exclude-path); de pagina wordt niet geopend en hoort niet bij het onderzoek`;
};

/** Whether a request opens a page in the tab itself, not in an embedded frame. */
const opensPage = (request: Request): boolean => {
  try {
    return request.isNavigationRequest() && request.frame().parentFrame() === null;
  } catch {
    return false;
  }
};

/** Whether a request loads a document in an embedded frame. False when the browser cannot say which frame it is for, as for a new window: that is a page. */
const opensFrame = (request: Request): boolean => {
  try {
    return request.isNavigationRequest() && request.frame().parentFrame() !== null;
  } catch {
    return false;
  }
};

/**
 * Whether what a page embeds from this host outside the scope is read as any visitor's browser reads it: a window, or the
 * connection of a chat. Not with a strict scope, and never on this machine or a local network when the site does not run there.
 */
const readsOutside = (scope: Scope, url: string): boolean =>
  !scope.strict && /^(https?|wss?):/i.test(url) && !privateFromPublicSite(url, (scope.siteHosts ?? scope.hosts).map((host) => `https://${host}`));

/**
 * Everything a session page may not do, enforced where requests leave the browser: no
 * method other than GET or HEAD, no page on a host outside the scope, and no message over
 * a WebSocket. What a page embeds is part of that page: unless the scope is strict, a window of another
 * party loads and a socket to another party connects, as in the sweep, and only what they would send is
 * held back (#965). Each refusal is recorded. One exception is the origin of a test environment
 * that the run was given at inventory: writes and socket messages to it pass, and each is
 * recorded too. The other is a read request of a checked site model: the method, origin and
 * path a rule covers (see `readMatches`), also on a host outside the scope, recorded as a read, and so is a POST a fixed
 * read rule of loep covers (see `fixedReadOf`) unless the scope is strict or it is a navigation. Cloudflare's check
 * whether the browser is a robot passes as well, because Cloudflare answers it and the site never
 * gets it (see `isChallenge`); what would otherwise have been refused is recorded. An origin of
 * the site that blocked the run (see `Blockade`) is asked nothing at all; what the site answers
 * and which navigations fail is told to the blockade. With `waitOutPause` a short pause after a
 * 429 is waited out first, as the sweep does for its pages; without it a request is refused at once,
 * so a session lets its agent know when it opens a page that it should come back after the pause.
 * Registered after the context's own routes, so it decides first.
 */
export async function guardContext(context: BrowserContext, scope: Scope, guard: Guard, reads: readonly ReadRequest[] = [], blockade?: Blockade, waitOutPause = false): Promise<void> {
  const runDir = runOf(scope);
  requireBoundary(context, runDir);
  // The terms loep types in a search: a body is only taken for a search by its term when it carries one of these.
  const terms = runDir !== undefined ? searchTermsForRun(runDir) : [];
  const note = (kind: Blocked["kind"], method: string, url: string, resourceType: string): void => {
    guard.blocked.push({ at: new Date().toISOString(), kind, method, url: url.slice(0, MAX_URL), resourceType });
  };
  watchNotLoaded(context, scope, (entry) => (guard.notLoaded ??= []).push(entry));
  // The test environment of the run, for the read rules of loep there: from the scope, which has the permission also where this process has no `runWrites`.
  // A recheck may send nothing, and reads by the same rules on the environments the evaluation declared (#988).
  const environment = scope.writes?.origins ?? (runDir !== undefined ? testEnvironmentsForRun(runDir).flat() : []);
  if (environment.length > 0) setTestEnvironment(context, { origins: environment, loggedIn: runDir !== undefined && hasLogin(runDir) });
  // What the boundary refused is no answer of the site: it stands in what the session reports, as anything the guard holds back.
  // Only with a boundary: elsewhere such a header comes from the site.
  if (runDir !== undefined && shieldForRun(runDir)) {
    context.on("response", (response) => {
      if (response.status() !== REFUSED_STATUS) return;
      const reason = response.headers()[REFUSED_HEADER];
      if (!reason) return;
      const request = response.request();
      let reasonNl: string;
      try {
        reasonNl = decodeURIComponent(reason);
      } catch {
        return;
      }
      guard.blocked.push({ at: new Date().toISOString(), kind: "boundary", method: request.method(), url: request.url().slice(0, MAX_URL), resourceType: request.resourceType(), reasonNl });
    });
  }
  if (blockade) {
    context.on("response", (response) => {
      const url = response.url();
      if (!inScope(scope, url)) return;
      const status = response.status();
      if (status === 429) return blockade.tooMany(url, response.headers()["retry-after"], response.request().isNavigationRequest());
      // A firewall that refuses navigations with 401 or 403 after the site served pages refuses the run; the error page is no page of the site.
      if (REFUSAL_STATUSES.has(status) && response.request().isNavigationRequest() && response.request().method() === "GET") blockade.refusedNavigation(url, status, response.headers(), async () => (await response.body()).length);
      // A refused navigation is answered here with "no content": that is not the site.
      if (response.request().isNavigationRequest() && response.request().method() === "GET" && status >= 200 && status < 400 && status !== 204) blockade.loaded(url);
    });
    context.on("requestfailed", (request) => {
      if (request.isNavigationRequest() && inScope(scope, request.url()) && !STOPPED.test(request.failure()?.errorText ?? "")) blockade.failed(request.url());
    });
  }
  // A personal link from a mail can say `afmelden`, and then it is about the mail and not about the session.
  const loggingOut = (url: string): boolean => logsOut(url) && !(runDir !== undefined && shieldForRun(runDir)?.touchesGuarded(url));
  // A redirect that would carry a secret of the run off the site is asked against the scope of the session, and noted with the rest (#891).
  noteSecretRedirects(context, scope, guard);
  setReadSite(context, scope);
  await context.route("**/*", timelineBound(async (route: Route) => {
    const request = route.request();
    await secretRedirectsWatched(request);
    const method = request.method();
    const url = request.url();
    const type = request.resourceType();
    // An aborted navigation replaces the page with an error page. "No content" leaves the page as it was.
    const refuse = (): Promise<void> => {
      markRefused(request);
      return request.isNavigationRequest() ? route.fulfill({ status: 204, body: "" }) : route.abort("blockedbyclient");
    };
    // The next step of a redirect that is fetched or repeated here carries the headers of this request, and a repeat its body: off the hosts of the site, it is asked again whether a secret of the run goes with it.
    const keepsSecrets = (allowed: (target: string) => boolean) => async (target: string): Promise<boolean> => {
      if (!allowed(target)) return false;
      if (onSite(scope, target)) return true;
      const leaves = await secretLeavesRunNl(context, { hosts: scope.hosts, runDir }, request, target);
      if (leaves) guard.blocked.push({ at: new Date().toISOString(), kind: "scope", method, url: target.slice(0, MAX_URL), resourceType: type, reasonNl: leaves });
      return leaves === null;
    };
    // A request to an origin the run is not asking now is refused. A caller that waits out a short pause, as the sweep
    // does for a page that is already open, lets it go through once the pause is over; a pause that is longer, or for the
    // rest of the run, still refuses. What is refused is noted, and a stylesheet or script among it as not arrived.
    const refusal = async (): Promise<BlockadeEntry | null> => (blockade ? (waitOutPause ? await blockade.pause(url, PAUSE_IN_PAGE_SECONDS, PAUSE_IN_PAGE_SECONDS * 1000) : blockade.refuses(url)) : null);
    let refusedBy = await refusal();
    // A picture waits for its turn, and a 429 can come in while it does. After that pause it waits again, or all of them would go at once.
    if (!refusedBy) await pictureTurn(request, blockade);
    while (!refusedBy && blockade?.refuses(url)) {
      refusedBy = await refusal();
      if (!refusedBy) await pictureTurn(request, blockade);
    }
    if (refusedBy) {
      guard.blocked.push({ at: new Date().toISOString(), kind: "blockade", method, url: url.slice(0, MAX_URL), resourceType: type, reasonNl: refusalNl(refusedBy) });
      noteRefusedByBlockade(request, refusedBy);
      return refuse();
    }
    // In a run with a login nothing logs out: the session has to last for everything that comes after.
    if (loggingOut(url)) {
      note("logout", method, url, type);
      return refuse();
    }
    // Cloudflare's own host lies outside every scope: a strict scope keeps it out.
    if (isChallenge(url, (host) => answeredByCloudflare(context, host), { method, navigation: request.isNavigationRequest() }) && (inScope(scope, url) || !scope.strict)) {
      if ((method !== "GET" && method !== "HEAD") || !inScope(scope, url)) (guard.challenges ??= []).push({ at: new Date().toISOString(), method, url: url.slice(0, MAX_URL) });
      return proceed(route, context, (target) => inScope(scope, target));
    }
    if (method !== "GET" && method !== "HEAD") {
      // A read of the test environment of the run: a Connect call that only gets data, or the renewal of the login. Recorded as a read, never counted as sending.
      // The rules hold only on an origin the person who declared the test environment named, so a secret of the run may go there; a redirect stays on those origins.
      // A strict scope gives no free read to a declared host the inventory did not set: such a request goes on as a write would, through the budget.
      const environment = scope.strict && !inScope(scope, url) ? null : environmentReadOf(context, request);
      if (environment) {
        (guard.reads ??= []).push({ at: new Date().toISOString(), method, url: url.slice(0, MAX_URL), rule: environment.id, fixed: true });
        const { mayRepeat, mayFollow } = environmentFollow(context, request, environment);
        return passOn(route, context, mayRepeat, (target) => mayFollow(target) && (!scope.strict || inScope(scope, target))).then(() => undefined);
      }
      // A fixed read rule of loep: an embedded player fetching what it shows. Recorded as a read, never counted as sending; a strict scope keeps it out.
      // A navigation, such as a form posting to that address, is no fetch of a player and is never covered.
      // Only a fixed read to the site itself goes without asking whether it carries a secret of the run: a window of another party is in the scope, but is that other party.
      const fixed = scope.strict ? null : fixedReadOf(context, request);
      if (fixed) {
        const other = fixedReadRefusalNl(fixed, { method, url, body: bodyOf(request) }, runDir !== undefined && runHasSecrets(runDir));
        if (other) {
          guard.blocked.push({ at: new Date().toISOString(), kind: "method", method, url: url.slice(0, MAX_URL), resourceType: type, reasonNl: other });
          return refuse();
        }
        const leaves = onSite(scope, url) ? null : await secretLeavesRunNl(context, { hosts: scope.hosts, runDir }, request);
        if (leaves) {
          guard.blocked.push({ at: new Date().toISOString(), kind: "scope", method, url: url.slice(0, MAX_URL), resourceType: type, reasonNl: leaves });
          return refuse();
        }
        (guard.reads ??= []).push({ at: new Date().toISOString(), method, url: url.slice(0, MAX_URL), rule: fixed.id, fixed: true });
        // Repeated only to the address of the same rule. Followed where a GET of the page itself may go: ReadSpeaker sends the browser on to the server that made the sound.
        return passOn(route, context, keepsSecrets((target) => fixedReadOf(context, request, target)?.id === fixed.id), keepsSecrets((target) => inScope(scope, target) || onFixedOrigin(fixed, target) || readsOutside(scope, target))).then(() => undefined);
      }
      const body = bodyOf(request);
      const read = readDecision(reads, method, url, request.headers(), body);
      if (read?.pass) {
        (guard.reads ??= []).push({ at: new Date().toISOString(), method, url: url.slice(0, MAX_URL), rule: read.rule.id, service: read.rule.service });
        // Repeated only to an address a rule of the same service covers; otherwise followed only inside the scope or on an origin the rule covers.
        return passOn(route, context, (target) => readRuleFor(reads, method, target)?.service === read.rule.service, (target) => inScope(scope, target) || onReadOrigin(read.rule, target)).then(() => undefined);
      }
      if (read) {
        guard.blocked.push({ at: new Date().toISOString(), kind: "method", method, url: url.slice(0, MAX_URL), resourceType: type, reasonNl: read.reasonNl });
        return refuse();
      }
      // Whether the body has the form of a search: what the explorer needs to record a read request, never the body itself.
      const search = method === "POST" ? searchServicesOf(body, pathOf(url), terms) : [];
      // A search no rule covers is held back as a search, also to an origin that may be written to: searching costs nothing from the budget, and the explorer records the read request.
      // Not a filter form: it is known only by the names of its fields, and a form that records something, such as a consent or a choice in a form in steps, can be named the same. Where sending is allowed it is sent.
      if (search.every((service) => service === "filterform") && isWriteOrigin(scope.writes, url)) {
        // Every write takes one from the budget of the whole run; when it is used up the write is held back as without permission. When the previous one was too recent,
        // it waits for its turn within the time of the command, and is held back when that turn does not come in time.
        // The same request as one sent before is answered from its recording. Where the server sends the browser next is not asked here again: it has to be inside the scope.
        return sendOrReplay(context, route, scope.writes!, { sender: guard.sender, mayFollow: (target) => inScope(scope, target), until: sendDeadlineOf(guard.sender, request.isNavigationRequest()) }).then((outcome) => {
          if (outcome.kind === "refused") guard.blocked.push({ at: new Date().toISOString(), kind: "method", method, url: url.slice(0, MAX_URL), resourceType: type, reasonNl: outcome.reasonNl, writeBudget: outcome.budget });
          else if (outcome.kind === "replayed") (guard.replays ??= []).push({ ...outcome.replay, noteNl: outcome.noteNl });
          else (guard.passed ??= []).push(outcome.entry, ...(outcome.repeated ? [outcome.repeated] : []));
        });
      }
      guard.blocked.push({ at: new Date().toISOString(), kind: "method", method, url: url.slice(0, MAX_URL), resourceType: type, ...(search.length > 0 ? { search } : {}) });
      return refuse();
    }
    const wanted = socketWantedBy(url);
    if (wanted !== null) {
      guard.blocked.push({ at: new Date().toISOString(), kind: "socket", method: "SEND", url: wanted.slice(0, MAX_URL), resourceType: "websocket", reasonNl: WORKER_SOCKET_NL });
      return refuse();
    }
    // Another site on the same host: the session does not open it, as it would not open any site outside the run.
    if (opensPage(request) && outsideSitePath(scope, url)) {
      note("scope", method, url, type);
      return refuse();
    }
    // A part of the site the run leaves out: no page there is opened, not in the tab and not in a frame.
    const excluded = request.isNavigationRequest() ? excludedPageNl(scope, url) : null;
    if (excluded) {
      guard.blocked.push({ at: new Date().toISOString(), kind: "scope", method, url: url.slice(0, MAX_URL), resourceType: type, reasonNl: excluded });
      return refuse();
    }
    const viaParty = throughParty(scope, request);
    if (inScope(scope, url) || viaParty) {
      if (await linkRefused(scope, guard, request)) return refuse();
      // A window of another party is in the scope, but is that other party: only a read of the site itself goes without asking whether it carries a secret of the run.
      // A guarded link of a mail goes to the party that sent it, and carries its code by design.
      const leaves = onSite(scope, url) || viaParty ? null : await secretLeavesRunNl(context, { hosts: scope.hosts, runDir }, request);
      if (leaves) {
        guard.blocked.push({ at: new Date().toISOString(), kind: "scope", method, url: url.slice(0, MAX_URL), resourceType: type, reasonNl: leaves });
        return refuse();
      }
      return proceed(route, context, keepsSecrets((target) => inScope(scope, target)));
    }
    // What the page already holds (data:, blob:) sends nothing anywhere; as the address of a page it is never in the scope.
    if (!request.isNavigationRequest() && /^(data|blob):/.test(url)) return route.continue();
    if (readsOutside(scope, url) && !request.isNavigationRequest() && (RENDERING_TYPES.has(type) || READ_TYPES.has(type))) {
      const leaves = await secretLeavesRunNl(context, { hosts: scope.hosts, runDir }, request);
      if (leaves) {
        guard.blocked.push({ at: new Date().toISOString(), kind: "scope", method, url: url.slice(0, MAX_URL), resourceType: type, reasonNl: leaves });
        return refuse();
      }
      const host = new URL(url).hostname;
      guard.outsideScopeLoaded[host] = (guard.outsideScopeLoaded[host] ?? 0) + 1;
      return proceed(route, context, keepsSecrets((target) => inScope(scope, target) || readsOutside(scope, target)));
    }
    // An embedded window of another party is part of the page it stands on: it loads, as in the sweep. Its host does not join the run.
    if (opensFrame(request) && readsOutside(scope, url)) {
      const leaves = await secretLeavesRunNl(context, { hosts: scope.hosts, runDir }, request);
      if (leaves) {
        guard.blocked.push({ at: new Date().toISOString(), kind: "scope", method, url: url.slice(0, MAX_URL), resourceType: type, reasonNl: leaves });
        return refuse();
      }
      const host = new URL(url).hostname;
      guard.outsideScopeLoaded[host] = (guard.outsideScopeLoaded[host] ?? 0) + 1;
      return proceed(route, context, keepsSecrets((target) => inScope(scope, target) || readsOutside(scope, target)));
    }
    note("scope", method, url, type);
    return refuse();
  }));
  await context.routeWebSocket(/.*/, async (socket) => {
    const url = socket.url();
    // A probe that acts on a field holds the context: a socket opened then never connects (see hold.ts).
    if (holdsConnection(context)) {
      note("socket", "GET", url, "websocket");
      return void socket.close();
    }
    const refusedBy = blockade?.refuses(url);
    // The socket opens, so the page keeps working, and what the server says still arrives. Nothing the page says is passed on.
    // A socket opens a connection of its own, and on this machine WebKit does that past the proxy.
    // Cloudflare's check opens a socket of its own, on the terms of its other requests: Cloudflare answers it, and a strict scope keeps its host out.
    const challenge = !refusedBy && isChallenge(url, (host) => answeredByCloudflare(context, host)) && (inScope(scope, url) || !scope.strict);
    // A chat of another party connects to a host of its own. Connecting sends no message, so it connects as in the sweep, and what the page says is held back below.
    const outside = !refusedBy && !challenge && !inScope(scope, url) && readsOutside(scope, url);
    // A connection carries the cookies of its address and the protocols the page names, which some services use for a token: off the site neither may hold a secret of the run.
    const opening: SentRequest = { url: () => url, method: () => "GET", headers: () => ({ "sec-websocket-protocol": socket.protocols().join(", ") }), postData: () => null };
    const leaves = refusedBy || challenge || onSite(scope, url) || !(outside || inScope(scope, url)) ? null : await secretLeavesRunNl(context, { hosts: scope.hosts, runDir }, opening, url.replace(/^ws/i, "http"));
    const allowed = (inScope(scope, url) || challenge || outside) && !refusedBy && leaves === null;
    const pastTheProxy = allowed && opensNoConnection(context) && isThisMachine(new URL(url).hostname);
    const server = allowed && !pastTheProxy ? socket.connectToServer() : null;
    if (pastTheProxy) guard.blocked.push({ at: new Date().toISOString(), kind: "boundary", method: "GET", url: url.slice(0, MAX_URL), resourceType: "websocket", reasonNl: SOCKET_REFUSED_NL });
    else if (refusedBy) guard.blocked.push({ at: new Date().toISOString(), kind: "blockade", method: "GET", url: url.slice(0, MAX_URL), resourceType: "websocket", reasonNl: refusalNl(refusedBy) });
    else if (leaves) guard.blocked.push({ at: new Date().toISOString(), kind: "scope", method: "GET", url: url.slice(0, MAX_URL), resourceType: "websocket", reasonNl: leaves });
    else if (!server) note("scope", "GET", url, "websocket");
    else if (challenge) (guard.challenges ??= []).push({ at: new Date().toISOString(), method: "GET", url: url.slice(0, MAX_URL) });
    else if (outside) guard.outsideScopeLoaded[new URL(url).hostname] = (guard.outsideScopeLoaded[new URL(url).hostname] ?? 0) + 1;
    else (guard.sockets ??= []).push(url.slice(0, MAX_URL));
    // Only a socket of the test environment may carry what the page says.
    const free = server !== null && isWriteOrigin(scope.writes, url);
    const frames = new SocketFrames(MESSAGE_VALUES);
    const opened = Date.now();
    // On the socket of the test environment the answer to a real message is recorded, and a message that was sent before is played from its recording.
    const recordings = free ? socketRecordings(scope.writes!.runDir, scope.writes!.source, MESSAGE_VALUES) : null;
    let recorder: Recorder | null = null;
    // A page that is closed hears nothing more: what the server says after that is no part of the answer the page got.
    context.once("close", () => recorder?.end());
    if (free) {
      server!.onMessage((reply) => {
        socket.send(reply);
        recorder?.frame(reply);
      });
      // A handler for closing takes over passing it on: the server is closed as the page closed its side.
      socket.onClose((code, reason) => {
        recorder?.end();
        void server!.close({ code, reason }).catch(() => undefined);
      });
    }
    socket.onMessage((message) => {
      // A probe that acts on a field holds back every frame, also to a write origin (see hold.ts).
      if (holdsFrame(context)) return note("socket", "SEND", url, "websocket");
      // What the check says goes to Cloudflare and takes nothing from the budget: the site never gets it.
      if (challenge && server) return void server.send(message);
      // A socket that never connected, by the scope or the blockade, is noted as that: nothing about it waits for sending.
      if (!server) return;
      if (!free) return note("socket", "SEND", url, "websocket");
      const counted = frames.counts(message, guard.idle);
      // What a page sends right after it connects has to arrive; a later frame is something an agent did.
      const anyFrame = Date.now() - opened >= GREETING_MS;
      if (counted) {
        const recording = recordings!.find(url, message, anyFrame);
        if (recording) {
          const replayed = recordings!.replayed(url, recording, guard.sender);
          (guard.replays ??= []).push({ ...replayed, noteNl: replayNl(recording, replayed.matchedOn) });
          return playRecording(recording, (reply) => socket.send(reply));
        }
      }
      // Every frame takes one from the budget, unless it is shown to be a heartbeat or a message of the protocol: that passes and is only noted.
      const claim = counted ? scope.writes!.claim("SEND", url, { message: true, sender: guard.sender }) : { ok: true as const, entry: scope.writes!.record("SEND", url, { sender: guard.sender }) };
      if (!claim.ok) {
        guard.blocked.push({ at: new Date().toISOString(), kind: "socket", method: "SEND", url: url.slice(0, MAX_URL), resourceType: "websocket", reasonNl: claim.reasonNl, writeBudget: claim.budget });
        return;
      }
      (guard.passed ??= []).push(claim.entry);
      server!.send(message);
      // Only a message with a test value starts a recording, and ends the one before it.
      const next = counted ? recordings!.start(url, message, guard.sender, anyFrame) : null;
      if (next) {
        recorder?.end();
        recorder = next;
      }
    });
  });
}

export type Download =
  | { ok: true; url: string; bytes: number; contentType: string | null; /** Why the file is not whole, when it is not. */ truncated: "size" | "time" | null; /** What the server said identifies this version of the file, for a later conditional request. */ etag?: string | null; lastModified?: string | null }
  | { ok: false; reason: string; /** The server answered a conditional request with 304: the file at `url` is the one the caller has. Only with `ifUnchanged`. */ notModified?: { url: string } };

/** The validators of a file fetched before: with them the server can answer 304 instead of sending the file again. */
export interface Validators {
  etag?: string | null;
  lastModified?: string | null;
}

const MAX_REDIRECTS = 5;

/**
 * Fetch a file for a measurement that is done outside the browser, under the rules a page of
 * the session is held to: only GET, only over http, and only inside the scope. A file of a
 * kind a page needs to look and sound the way it does may come from another host unless the
 * scope is strict, exactly as the browser was allowed to load it; `resourceType` says which
 * kind, in the words of the browser. Every hop of a redirect is asked again. What is refused
 * is recorded with the refusals of the page, what comes from outside the scope is counted with
 * the rest. An origin the blockade of the run refuses is not asked, as the browser of a session
 * does not ask it, and a 429 or no answer inside the scope is told to it; every caller says which blockade
 * holds, or that none does. Stops at `maxBytes` or when the time is up and says so.
 */
export async function guardedDownload(scope: Scope, guard: Guard, address: string, to: string, options: { resourceType: string; maxBytes: number; timeoutMs: number; headers?: (url: string) => Promise<Record<string, string>>; blockade: Blockade | undefined; ifUnchanged?: Validators }): Promise<Download> {
  const abort = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, options.timeoutMs);
  let url = address;
  let answered = false;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return { ok: false, reason: "het adres is geen geldig adres" };
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return { ok: false, reason: `het adres begint met ${parsed.protocol} en is niet op te halen` };
      // The real value of an alias is only filled in on the way out of the browser: from here the site would show another page.
      if (shieldOf(runOf(scope), url)?.carriesAlias(url)) return { ok: false, reason: "dit adres heeft een vervanging voor een geheim erin en is alleen in de browser van de sessie te openen" };
      if (!inScope(scope, url)) {
        if (scope.strict || !RENDERING_TYPES.has(options.resourceType)) {
          guard.blocked.push({ at: new Date().toISOString(), kind: "scope", method: "GET", url: url.slice(0, MAX_URL), resourceType: options.resourceType });
          return { ok: false, reason: `${parsed.hostname} ligt buiten de scope van de run` };
        }
        guard.outsideScopeLoaded[parsed.hostname] = (guard.outsideScopeLoaded[parsed.hostname] ?? 0) + 1;
      }
      // A blocked origin is not asked; a caller that can wait out a short pause does so before.
      const refusedBy = options.blockade?.refuses(url);
      if (refusedBy) {
        const reasonNl = new OriginBlocked(url, refusedBy).message;
        guard.blocked.push({ at: new Date().toISOString(), kind: "blockade", method: "GET", url: url.slice(0, MAX_URL), resourceType: options.resourceType, reasonNl });
        return { ok: false, reason: reasonNl };
      }
      // A file behind a login is asked for with the session of the run, and only inside the scope.
      const cookie = inScope(scope, url) ? loginCookieHeader(url) : null;
      // In a run with secrets the answer gets the aliases too: this file goes in the run.
      // A conditional request: a server that knows the file did not change answers 304 and sends nothing.
      const conditional = { ...(options.ifUnchanged?.etag ? { "if-none-match": options.ifUnchanged.etag } : {}), ...(options.ifUnchanged?.lastModified ? { "if-modified-since": options.ifUnchanged.lastModified } : {}) };
      answered = false;
      const response = await shieldedFetch(shieldOf(runOf(scope), url), url, { method: "GET", redirect: "manual", signal: abort.signal, headers: { ...(cookie ? { cookie } : {}), ...conditional, ...((await options.headers?.(url)) ?? {}) } }, { maxBytes: options.maxBytes, runDir: runOf(scope) });
      answered = true;
      if (inScope(scope, url)) options.blockade?.reached(url);
      // A file that is fetched outside the browser is no navigation: a 429 pauses, and never ends the run.
      if (response.status === 429 && inScope(scope, url)) options.blockade?.tooMany(url, response.headers.get("retry-after") ?? undefined, false);
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel().catch(() => undefined);
        url = new URL(location, url).href;
        continue;
      }
      if (response.status === 304 && options.ifUnchanged) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: false, reason: "de server antwoordt met 304: niet veranderd", notModified: { url } };
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: false, reason: `de server antwoordt met ${response.status}` };
      }
      const file = createWriteStream(to);
      let bytes = 0;
      let truncated: "size" | "time" | null = null;
      try {
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          const room = options.maxBytes - bytes;
          const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
          bytes += part.length;
          if (!file.write(part)) await new Promise<void>((resolve) => file.once("drain", () => resolve()));
          if (bytes >= options.maxBytes) {
            truncated = "size";
            abort.abort();
            break;
          }
        }
      } catch (error) {
        // What arrived before the time was up is kept; anything else that breaks off is no answer.
        if (!timedOut && truncated === null) throw error;
        truncated ??= "time";
      } finally {
        await new Promise<void>((resolve) => file.end(resolve));
      }
      // In a run with secrets the answer was read before this point: the time can have run out there, and this is what arrived.
      if (timedOut) truncated ??= "time";
      if (bytes === 0) return { ok: false, reason: timedOut ? "geen antwoord binnen de tijd" : "de server stuurt een leeg bestand" };
      maskFile(to, response.headers.get("content-type") ?? undefined);
      return { ok: true, url, bytes, contentType: response.headers.get("content-type"), truncated, etag: response.headers.get("etag"), lastModified: response.headers.get("last-modified") };
    }
    return { ok: false, reason: "te veel doorverwijzingen" };
  } catch (error) {
    // No answer at all counts as for a page: a few files in a row are the site that is down, not files that are gone (#978).
    const code = noAnswerCode(error) ?? (timedOut && !answered ? "ETIMEDOUT" : null);
    if (code !== null && inScope(scope, url)) options.blockade?.failed(url, { distinct: true, error: code });
    return { ok: false, reason: timedOut ? "geen antwoord binnen de tijd" : `ophalen mislukt: ${((error as Error).message ?? String(error)).split("\n")[0]!.slice(0, 120)}` };
  } finally {
    clearTimeout(timer);
  }
}

const runOf = (scope: Scope): string | undefined => scope.runDir ?? scope.writes?.runDir;

/** A personal link on an origin of another party, opened as a page. Nothing else goes there, and what it leads to is decided at the boundary (`followThrough`). */
function throughParty(scope: Scope, request: Request): boolean {
  if (!request.isNavigationRequest() || !scope.linkOrigins?.includes(new URL(request.url()).origin)) return false;
  return shieldOf(runOf(scope), request.url())?.guardedId(request.url()) != null;
}

/**
 * A navigation to a guarded address takes from the budget like any write, and a session that may
 * not send may not open one at all: whether it is refused, and noted as refused. Asked once per
 * navigation, by the guard that passes it on. Held back only for the spacing, it waits for its turn
 * within the time of the command (see `claimInTurn`).
 */
async function linkRefused(scope: Scope, guard: Guard, request: Request): Promise<boolean> {
  const url = request.url();
  const shield = request.isNavigationRequest() ? shieldOf(runOf(scope), url) : null;
  if (!shield) return false;
  if (!scope.writes) {
    if (!shield.touchesGuarded(url)) return false;
    guard.blocked.push({ at: new Date().toISOString(), kind: "method", method: request.method(), url: url.slice(0, MAX_URL), resourceType: request.resourceType(), reasonNl: "deze sessie mag niet versturen, en een persoonlijke link openen telt als versturen" });
    return true;
  }
  const link = shield.guardedId(url);
  const refused = link ? await claimLinkInTurn(scope.writes, url, link, guard.sender, sendDeadlineOf(guard.sender, true)) : null;
  if (refused) guard.blocked.push({ at: new Date().toISOString(), kind: "method", method: request.method(), url: url.slice(0, MAX_URL), resourceType: request.resourceType(), reasonNl: refused.reasonNl, writeBudget: refused.budget });
  return refused !== null;
}

/** An answer the protocol session paused, as far as the watches on redirects read it. */
interface PausedAnswer {
  requestId: string;
  frameId: string;
  resourceType: string;
  request: { url: string; method: string; headers: Record<string, string>; postData?: string };
  responseStatusCode?: number;
  responseHeaders?: { name: string; value: string }[];
}

/** Where a paused answer sends the browser on to, or null when it is no redirect. */
const locationOf = (event: PausedAnswer): string | null => {
  const status = event.responseStatusCode ?? 0;
  if (status < 300 || status >= 400) return null;
  return event.responseHeaders?.find((header) => header.name.toLowerCase() === "location")?.value ?? null;
};

/**
 * Pause the answers of a page on a protocol session of Chromium, and those of every embedded frame that the browser runs in a
 * process of its own, which answer on a session of their own. `holdBack` says per answer whether it fails instead of going on;
 * a redirect that fails is not followed; `embedded` asks whether the answer is for an embedded frame and not for the page itself. Resolves once the page's session pauses. `onFrame` hears the installation for such a frame.
 */
async function pauseAnswers(page: Page, pattern: { urlPattern: string; resourceType?: "Document"; requestStage: "Response" }, holdBack: (event: PausedAnswer, embedded: () => boolean) => boolean | Promise<boolean>, onFrame?: (frame: Frame, installed: Promise<void>) => void): Promise<void> {
  const enable = (cdp: CDPSession): Promise<unknown> => cdp.send("Fetch.enable", { patterns: [pattern] });
  const watch = async (cdp: CDPSession, ofFrame: boolean): Promise<void> => {
    // The main frame has the id of the tab. Asked before anything is paused, and of the browser: a page whose own answer is
    // paused does not reply. Without that id an answer counts as one for the page itself, which is held to more.
    const page = ofFrame ? null : await cdp.send("Target.getTargetInfo").then(({ targetInfo }) => targetInfo.targetId, () => null); // empty: null holds every answer to the terms of the page itself, which are stricter
    const embedded = (event: PausedAnswer): boolean => ofFrame || (page !== null && event.frameId !== page);
    cdp.on("Fetch.requestPaused", (event) => {
      // A question that fails is held back: the answer is a redirect that may carry a secret, and nobody can say it does not.
      void Promise.resolve()
        .then(() => holdBack(event as PausedAnswer, () => embedded(event as PausedAnswer)))
        .catch(() => true)
        .then((held) => (held ? cdp.send("Fetch.failRequest", { requestId: event.requestId, errorReason: "BlockedByClient" }) : cdp.send("Fetch.continueRequest", { requestId: event.requestId })))
        .catch(() => undefined);
    });
    await enable(cdp);
  };
  await watch(await page.context().newCDPSession(page), false);
  // An embedded frame that the browser runs in a process of its own answers on a session of its own; the session of the page does not see what such a frame asks for.
  const own = new Map<Frame, CDPSession>();
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) return;
    const installed = (async () => {
      const seen = own.get(frame);
      if (seen && (await enable(seen).then(() => true, () => false))) return;
      own.delete(frame);
      const cdp = await page.context().newCDPSession(frame).catch(() => null); // empty: a frame in the process of the page has no session of its own, and is watched by that of the page
      if (!cdp) return;
      own.set(frame, cdp);
      await watch(cdp, true).catch(() => undefined);
    })();
    onFrame?.(frame, installed);
  });
}

/** Per context of Chromium with the boundary of a run around it: the scope a redirect is asked against, and where one that is held back is noted (see `guardSecretRedirects`). */
const secretRedirects = new WeakMap<BrowserContext, { scope: Pick<Scope, "hosts" | "siteHosts" | "runDir" | "excludedPaths" | "notFoundProbes">; note?: (entry: Blocked) => void }>();
/** Per page and per frame in a process of its own: the installation of that watch, which a request waits for (`secretRedirectsWatched`). */
const secretWatches = new WeakMap<Page | Frame, Promise<void>>();

/**
 * Chromium follows a redirect itself, past the route, with the headers of the request and, for a 307 or 308, its body; the cookies
 * for the next address it adds itself. For a fetch, a picture or anything else that is no navigation, nothing asked whether that next
 * step carries a secret of the run to a host outside the run, and for a cookie of the site on its whole domain the boundary put the
 * real value in (#891). So every answer of a page in such a context is paused on a protocol session, as `guardRedirects` does for a
 * document, and a redirect whose next step would carry a secret of the run off the hosts of the site (`secretLeavesRunNl`), also one
 * only by the cookies of the next address, fails there: the page gets a network error, as for a request the route refuses. Any other
 * answer goes on as it came, so the browser follows the redirect itself, with its own caching, streaming and what a page reads of it.
 * Only Chromium: WebKit and Firefox have no such session, and there the route fetches every step of a redirect it may see.
 */
export function guardSecretRedirects(context: BrowserContext, scope: Pick<Scope, "hosts" | "siteHosts" | "runDir">): void {
  if (context.browser()?.browserType().name() !== "chromium") return;
  secretRedirects.set(context, { scope });
  context.on("page", (page) => {
    const installed = pauseAnswers(page, { urlPattern: "*", requestStage: "Response" }, (event, embedded) => secretRedirectHeld(context, event, embedded), (frame, own) => secretWatches.set(frame, own)).catch(() => undefined);
    secretWatches.set(page, installed);
  });
}

/** For a session: ask a redirect against its scope and note what is held back with the rest of what it held back. */
export function noteSecretRedirects(context: BrowserContext, scope: Scope, guard: Guard): void {
  if (secretRedirects.has(context)) secretRedirects.set(context, { scope, note: (entry) => guard.blocked.push(entry) });
}

/** Wait until the answers of the page or frame of a request are paused, so no redirect of it passes unasked. Asked by a route, before the first step of the request goes. */
export async function secretRedirectsWatched(request: Request): Promise<void> {
  let frame: Frame;
  try {
    frame = request.frame();
  } catch {
    return;
  }
  await secretWatches.get(frame.page());
  await secretWatches.get(frame);
}

/** Whether the next step of this redirect would carry a secret of the run off the hosts of the site: then it is noted and held back. */
async function secretRedirectHeld(context: BrowserContext, event: PausedAnswer, embedded: () => boolean): Promise<boolean> {
  const location = locationOf(event);
  const watch = secretRedirects.get(context);
  if (location === null || !watch) return false;
  const target = new URL(location, event.request.url).href;
  const { scope } = watch;
  if (!/^https?:/i.test(target) || onSite(scope, target)) return false;
  // The next step as the browser sends it: a 303, or a 301 or 302 of a POST, goes on as a GET without a body; any other keeps both.
  const status = event.responseStatusCode!;
  const method = event.request.method;
  const keeps = !(((status === 301 || status === 302) && method === "POST") || (status === 303 && method !== "GET" && method !== "HEAD"));
  // The protocol shows the request with the cookies of its own address: the browser sends the next step the cookies it holds for that
  // address instead, which `secretLeavesRunNl` asks of the context. To another origin it drops `authorization` as well.
  const crossOrigin = new URL(target).origin !== new URL(event.request.url).origin;
  const headers = Object.fromEntries(
    Object.entries(event.request.headers)
      .map(([name, value]) => [name.toLowerCase(), value] as const)
      .filter(([name]) => name !== "cookie" && !(crossOrigin && name === "authorization")),
  );
  const next: SentRequest = { url: () => target, method: () => (keeps ? method : "GET"), headers: () => headers, postData: () => (keeps ? (event.request.postData ?? null) : null) };
  const leaves = await secretLeavesRunNl(context, scope, next, target);
  if (!leaves) return false;
  // A page that leaves the scope is noted by `guardRedirects` already.
  if (event.resourceType !== "Document" || inScope(scope, target) || embedded()) watch.note?.({ at: new Date().toISOString(), kind: "scope", method: next.method(), url: `${target.slice(0, MAX_URL)} (doorverwijzing vanaf ${event.request.url.slice(0, 120)})`, resourceType: event.resourceType.toLowerCase(), reasonNl: leaves, redirect: true });
  return true;
}

/**
 * A redirect is followed inside the browser without passing the route handler again. Watch
 * the answers to document requests and stop a redirect that leads the page out of the scope before it is followed.
 * An embedded window may be sent on to another host, as it may load from one (see `guardContext`).
 */
export async function guardRedirects(page: Page, scope: Scope, guard: Guard): Promise<void> {
  // A session and a step of the sweep can both ask for the watch of one page; a second Fetch session would pause every answer twice.
  // The promise is kept so a second caller waits for the same installation, and it is dropped again when the installation fails.
  const known = watchedPages.get(page);
  if (known) return known;
  const install = pauseAnswers(page, { urlPattern: "*", resourceType: "Document", requestStage: "Response" }, async (event, embedded) => {
    const location = locationOf(event);
    if (location === null) return false;
    const target = new URL(location, event.request.url).href;
    const excluded = excludedPageNl(scope, target);
    const leaves = excluded !== null || (!inScope(scope, target) && !(readsOutside(scope, target) && embedded()));
    if (leaves) guard.blocked.push({ at: new Date().toISOString(), kind: "scope", method: "GET", url: `${target.slice(0, MAX_URL)} (doorverwijzing vanaf ${event.request.url.slice(0, 120)})`, resourceType: "document", redirect: true, ...(excluded ? { reasonNl: excluded } : {}) });
    return leaves;
  });
  watchedPages.set(page, install);
  try {
    await install;
  } catch (error) {
    watchedPages.delete(page);
    throw error;
  }
}

/**
 * Whether the page itself, not a frame or a file in it, was sent to an address off the site: by a redirect or by its own
 * script, followed or held back. In a run with a login that is how a site looks where another party logs in and the session
 * ran out. `asked` is the address that was asked for: a page of another party that is opened on purpose was not sent there.
 * Call it before the first navigation; the function it returns says it for everything since.
 */
export function watchSentAway(page: Page, scope: Pick<Scope, "hosts" | "siteHosts">, guard: Guard, asked: string): () => boolean {
  const site = { siteHosts: scope.siteHosts ?? scope.hosts };
  const askedOrigin = new URL(asked).origin;
  let away = false;
  const ofPage = (request: Request): boolean => {
    try {
      return request.isNavigationRequest() && request.frame() === page.mainFrame();
    } catch {
      return false;
    }
  };
  page.on("request", (request) => {
    if (ofPage(request) && /^https?:/i.test(request.url()) && !onSite(site, request.url()) && new URL(request.url()).origin !== askedOrigin) away = true;
  });
  // Chromium never shows where a redirect goes that is held back: the request before it fails.
  page.on("requestfailed", (request) => {
    if (ofPage(request) && request.failure()?.errorText.includes("ERR_BLOCKED_BY_CLIENT")) away = true;
  });
  // The other browsers get "no content" for it, and only the guard knows; it does not say whether it was the page or a frame.
  const byRoute = page.context().browser()?.browserType().name() !== "chromium";
  return () => away || (byRoute && guard.blocked.some((entry) => entry.redirect && entry.resourceType === "document"));
}

/**
 * The same watch on redirects for a browser that has no protocol session to pause a response
 * in: WebKit and Firefox. A document request is fetched without following redirects; a
 * redirect that leads out of the scope is refused, any other answer is handed to the browser
 * as it came. Registered after `guardContext`, so it sees a request first and leaves
 * everything that is not a plain navigation inside the scope to that guard.
 */
export async function guardRedirectsByRoute(context: BrowserContext, scope: Scope, guard: Guard): Promise<void> {
  // The watch belongs to the context, so it is installed once, with the guard and the scope of the first caller.
  // A failed installation is dropped again, so a later page on the same context can try it anew.
  const known = watchedByRoute.get(context);
  if (known) return known;
  const install = context.route("**/*", async (route) => {

    const request = route.request();
    if (!request.isNavigationRequest() || request.method() !== "GET" || !/^https?:/.test(request.url()) || logsOut(request.url())) return route.fallback();
    // An embedded window of another party may be sent on as well, so each of its steps is asked too. One that carries a secret is for the guard, which refuses it.
    const outside = !inScope(scope, request.url());
    if (outside && (!opensFrame(request) || !readsOutside(scope, request.url()) || (await secretLeavesRunNl(context, { hosts: scope.hosts, runDir: scope.runDir }, request)))) return route.fallback();
    if (outside) guard.outsideScopeLoaded[new URL(request.url()).hostname] = (guard.outsideScopeLoaded[new URL(request.url()).hostname] ?? 0) + 1;
    if (await linkRefused(scope, guard, request)) return route.fulfill(REFUSED_ANSWER);
    try {
      const response = await route.fetch({ maxRedirects: 0 });
      const location = response.headers()["location"];
      if (response.status() >= 300 && response.status() < 400 && location) {
        const target = new URL(location, request.url()).href;
        const excluded = excludedPageNl(scope, target);
        if (excluded !== null || (!inScope(scope, target) && !(opensFrame(request) && readsOutside(scope, target)))) {
          guard.blocked.push({ at: new Date().toISOString(), kind: "scope", method: "GET", url: `${target.slice(0, MAX_URL)} (doorverwijzing vanaf ${request.url().slice(0, 120)})`, resourceType: "document", redirect: true, ...(excluded ? { reasonNl: excluded } : {}) });
          return await route.fulfill(REFUSED_ANSWER);
        }
      }
      return await fulfillAnswer(route, response, context, (target) => inScope(scope, target));
    } catch {
      // The page went away while the answer was on its way; there is nobody left to answer.
      return route.abort("failed").catch(() => undefined);
    }
  }).then(() => undefined);
  watchedByRoute.set(context, install);
  try {
    await install;
  } catch (error) {
    watchedByRoute.delete(context);
    throw error;
  }
}

/** Pages whose redirects the protocol session watches, with the installation, so a second caller waits for it instead of installing twice. */
const watchedPages = new WeakMap<Page, Promise<void>>();
/** Contexts whose redirects the route watches, with the installation; see `watchedPages`. */
const watchedByRoute = new WeakMap<BrowserContext, Promise<void>>();
/** Contexts on which a window that a page opens is closed, so that it is closed once and not on every call (#739). */
const watchedContexts = new WeakSet<BrowserContext>();

/**
 * Watch the redirects of a page the way a session does, in the browser the run has. A command of
 * the sweep opens a page with the handler of `newContext`, which a step of a redirect does not pass;
 * a click in a recipe that sends the page on to a part the run leaves out would open it anyway.
 * Call it before the first navigation of the page: the redirect of a load is watched only from then on.
 */
export async function watchRedirectsOn(page: Page, scope: Scope, guard: Guard): Promise<void> {
  const context = page.context();
  if (!watchedContexts.has(context)) {
    watchedContexts.add(context);
    // A window beside the page is no part of the sweep: close it as soon as it is there, as a session closes what
    // its page opens. The browser reports the window only once its first navigation has started, so a redirect of
    // that navigation has been asked for before the window closes; a watch on the window would come too late.
    context.on("page", (opened) => {
      void opened
        .opener()
        .then((opener) => (opener ? opened.close() : undefined))
        .catch(() => undefined);
    });
  }
  if (context.browser()?.browserType().name() === "chromium") return guardRedirects(page, scope, guard);
  // The route of the context covers every page on it, a popup included.
  return guardRedirectsByRoute(context, scope, guard);
}

/** What a person who receives a message from a run reads first: that it is a test by loep and needs no answer. */
const RECOGNIZABLE = "Testbericht van loep (toegankelijkheidsonderzoek), niet beantwoorden";

/**
 * Test values a session may enter in a field. There is no free text: nothing an agent makes up reaches a page.
 * Whatever can reach a person says it comes from loep; example.com is reserved and receives no mail.
 * A search term goes to a machine, not to a person, and stays a plain word: `search` is the term
 * of the run (see `testValuesForRun`), `test` only where a run has none; `search-none` finds nothing.
 */
export const TEST_VALUES: Record<string, string> = {
  text: RECOGNIZABLE,
  name: "Loep Testpersoon",
  email: "loep-test@example.com",
  "invalid-email": "geen-emailadres",
  number: "12",
  phone: "0612345678",
  postcode: "1234 AB",
  date: "2000-01-31",
  url: "https://example.com/",
  search: SEARCH_FALLBACK,
  "search-none": SEARCH_NONE,
  long: `${RECOGNIZABLE}. Dit is een lange testwaarde om te zien wat er gebeurt als een veld meer tekst krijgt dan het breed is, zonder dat de tekst iets betekent.`,
  empty: "",
};

/**
 * The test values of a run: `search` is the term the inventory chose, or the one the explorer showed on
 * a page of the site. In a session with a registration of its own, `email` is the address of that registration.
 */
export function testValuesForRun(runDir: string, session?: string): Record<string, string> {
  const own = ownRegistration(readMailboxState(runDir) ?? { registrations: [] }, session)?.alias;
  return { ...TEST_VALUES, search: searchTermForRun(runDir), ...(own ? { email: own } : {}) };
}

/**
 * The test values that mark a frame over a socket as a message an agent sent (see `isOurMessage`), whatever else is in it.
 * Left out: the search terms (`search`, `search-none`), which make a search and no message, and the
 * empty value and anything shorter than four characters, which also occur in frames that nobody typed.
 */
/** A frame this soon after a socket opened is the greeting of the page: it is never played from a recording. */
export const GREETING_MS = 2000;

export const MESSAGE_VALUES: readonly string[] = Object.entries(TEST_VALUES)
  .filter(([kind, value]) => kind !== "search" && kind !== "search-none" && value.trim().length >= 4)
  .map(([, value]) => value);

/** Keys a session may press: navigation and activation keys, and single characters to try key shortcuts. */
export const KEY_PATTERN = /^(?:(?:Shift|Control|Alt|Meta)\+)*(?:Enter|Space|Escape|Tab|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown|Backspace|Delete|F[1-9]|F1[0-2]|[a-z0-9/?.,=-])$/;

/** Spaces navigations to the same host, for every session in the process together. */
export class Politeness {
  private readonly last = new Map<string, number>();
  private delayMs: number;

  constructor(delayMs: number) {
    this.delayMs = delayMs;
  }

  /** A 429 made the run go slower: space at least this much from now on, never less (#749). */
  slowTo(delayMs: number): void {
    this.delayMs = Math.max(this.delayMs, delayMs);
  }

  /** Wait until the host may be navigated to again, and claim the slot. */
  async before(url: string): Promise<void> {
    let host: string;
    try {
      host = new URL(url).hostname;
    } catch {
      return;
    }
    const wait = (this.last.get(host) ?? 0) + this.delayMs - Date.now();
    this.last.set(host, Date.now() + Math.max(0, wait));
    if (wait > 0) {
      noteTimelineWait("pace", wait);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }

  /** A navigation happened that nobody announced, such as a click on a link. */
  seen(url: string): void {
    try {
      const host = new URL(url).hostname;
      this.last.set(host, Math.max(this.last.get(host) ?? 0, Date.now()));
    } catch {
      // Not a URL with a host (about:blank); nothing to space out.
    }
  }

  /** Time still to wait before an action on a page of this host that may navigate. */
  remaining(url: string): number {
    try {
      return Math.max(0, (this.last.get(new URL(url).hostname) ?? 0) + this.delayMs - Date.now());
    } catch {
      return 0;
    }
  }
}
