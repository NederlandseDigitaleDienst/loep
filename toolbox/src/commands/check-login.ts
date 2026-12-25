import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContext, Page, Request, Route } from "playwright";
import { loginCheckContext, openTab, PAGE_LIMITS_MS, tryPages, withPages } from "../browser/open.ts";
import { environmentReadOf, launchBrowser, wasRefused, type WriteGuard } from "../browser/session.ts";
import { gotoEnd } from "../browser/onward.ts";
import { environmentReadFor } from "../lib/environment-reads.ts";
import { addressAfterLateRedirect, announceSiteOrigins, loggedOutReasonNl, loginForRun, loginRefusalNl, logsOut, passwordFieldShows, runLoginMark, setRunLogin, siteOriginsOfRun, type LoginMark } from "../lib/login.ts";
import { siteUrlOfRun } from "../harness/lookup.ts";
import { scopeHost } from "../lib/origins.ts";
import { fixedReadFor, readDecision, runReads, setRunReads } from "../lib/reads.ts";
import { shieldForRun, type Shield } from "../lib/secrets.ts";
import { approvedReads } from "../lib/sitemodel.ts";
import { grantOriginsOf, grantsOf, isLocalHost, isThisMachine, runWrites, setRunWrites, writeAccess, writesForRun, type WritePermission, testEnvironmentsOf } from "../lib/writes.ts";
import { JWT, onSite, runScope, secretLeavesRunNl, setRunScope, TOKEN_NAME, type Scope } from "../session/safety.ts";

/**
 * The dry run of a login (`loep audit check-login`): before the inventory, open the landing page and a few pages in the
 * context loep checks the login in (`loginCheckContext`), with the scope the sweep has, and every write held back and
 * counted instead of sent. It finds at once what a person would otherwise meet one failure at a time: a session that falls
 * back in a fresh window, a call the app needs that goes to a host that was not declared, a stored value of the login that
 * reaches an API as its alias, a call that no read rule covers and that would take the budget for sending, and a session
 * that a second window can no longer use. What a read rule of loep lets through does go out, and the result says so.
 * Nothing goes to the budget or the logs of the run, and no body, header value or query is kept: only method, origin and a
 * path in which what looks like a code is masked.
 */

/** What loep did with one request in the dry run. */
export type Fate =
  /** A GET or HEAD that went. */
  | "read"
  /** A request that may change something, sent because a read rule of loep covers it (`rule`). */
  | "read-rule"
  /** To a declared origin, covered by no read rule: in the run it takes from the budget for sending. Held here. */
  | "budget-write"
  /** To an origin that is not declared a test environment: held, in the run too. */
  | "undeclared"
  /** It logs out: never sent. */
  | "logout"
  /** A personal link, such as one from a mail: opening it counts as sending. Never sent. */
  | "guarded"
  /** Held for another reason of the run, such as a blockade or a part of the site that is left out. */
  | "held"
  /** The network failed, not loep. */
  | "failed";

export interface SeenRequest {
  /** The first fresh window, or the second that starts from the same stored session after it. */
  window: 1 | 2;
  method: string;
  origin: string;
  /** Without query, with values of the run and what looks like a code masked. */
  path: string;
  fate: Fate;
  rule?: string;
  /** The answer, for a request that went. */
  status?: number;
  /** A value of the login went as the alias of loep to a host where the boundary does not put the real value. */
  aliasOutside?: true;
  /** A held request that carried something of the login: a value of the run, an authorization header or a token. */
  carriesLogin?: true;
  /** A held request for which the browser has a cookie, or with a header named for a token or a login: the app may need its answer. */
  credentials?: true;
  /**
   * A call whose answer the page needs: one a read rule of loep would let through once its origin is declared (a Connect
   * read, the renewal of the login), or a fetch of the page that reads with an authorization header. Never a picture, a
   * ping or a beacon.
   */
  dataCall?: true;
}

export interface CheckItem {
  /** Null: not tested, because something before it failed. */
  ok: boolean | null;
  textNl: string;
}

export interface Problem {
  kind: "no-test-environment" | "fell-back" | "second-window" | "unreachable" | "undeclared" | "alias" | "budget" | "held-elsewhere" | "error-answers";
  /** Whether the inventory should wait for this: exit code 1. */
  blocks: boolean;
  textNl: string;
  /** One line: what the person does. */
  doNl: string;
}

export interface CheckLoginResult {
  run: string;
  ok: boolean;
  pages: { url: string; window: 1 | 2; fellBackNl: string | null; unreachableNl?: string }[];
  checks: CheckItem[];
  problems: Problem[];
  requests: (SeenRequest & { count: number })[];
  /** Messages over a socket that were held back. */
  socketFramesHeld: number;
}

export interface CheckLoginOptions {
  run: string;
  /** Pages to open next to the landing page. */
  urls?: readonly string[];
  /** How many pages of the inventory to open, when there is one. */
  maxInventoryPages?: number;
  /** How long to stay on each page after it settled, for timers of the app such as a renewal of the session. */
  dwellMs?: number;
  browser?: Browser;
}

const DEFAULT_INVENTORY_PAGES = 4;
const DEFAULT_DWELL_MS = 3000;

/** A failure of a request that loep itself caused: a route that aborted it. */
const BLOCKED = /blocked|ERR_BLOCKED_BY_CLIENT|NS_ERROR_ABORT|cancelled by client/i;

const SAFE = new Set(["GET", "HEAD"]);

/** A segment of a path that looks like a code: long, with letters and digits mixed, as a token or an id of a session. */
const OPAQUE_SEGMENT = /^(?=[^/]*[A-Za-z])(?=[^/]*\d)[A-Za-z0-9._~+=%-]{20,}$/;
/** An e-mail address in a segment, also percent-encoded. */
const EMAIL = /[^/@]+(?:@|%40)[^/@]+\.[a-z]{2,}/gi;
/** A run of digits long enough to be a number of a person or a file. */
const LONG_DIGITS = /\d{6,}/g;

/** The path of an address without its query: every alias of the run, a JWT, an opaque code and a long number masked. */
export function maskedPath(url: URL, shield: Shield | null): string {
  let path = url.pathname;
  for (const secret of shield?.secrets ?? []) path = path.replaceAll(secret.alias, "<geheim>");
  return path
    .split("/")
    .map((segment) => segment.replace(EMAIL, "<e-mail>"))
    .map((segment) => (JWT.test(segment) ? "<token>" : OPAQUE_SEGMENT.test(segment) ? "<code>" : segment.replace(LONG_DIGITS, "<nummer>")))
    .join("/");
}

/** The first line of an error of the browser, without any address in it: an address can carry a code. */
export const errorWithoutAddressNl = (error: unknown): string =>
  ((error as Error)?.message ?? String(error))
    .split("\n")[0]!
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<adres>")
    .replace(/^[a-z]+\.[a-zA-Z]+:\s*/, "");

/** The pages the dry run opens: the landing page first, then those of the inventory, then those asked for. */
export function pagesToCheck(runDir: string, mark: LoginMark, urls: readonly string[], maxInventory: number): string[] {
  const path = join(runDir, "inventory.json");
  const found = existsSync(path) ? ((JSON.parse(readFileSync(path, "utf8")) as { pages?: { url: string }[] }).pages ?? []).map((page) => page.url) : [];
  return [...new Set([mark.landingUrl, ...found.slice(0, maxInventory), ...urls])];
}

interface Watch {
  seen: SeenRequest[];
  /** The notes still being made: awaited before the context closes, so none is lost. */
  pending: Promise<void>[];
  /** Requests the route of the dry run held back itself, with why. */
  heldHere: WeakMap<Request, "undeclared" | "guarded">;
}

/** The body of a request as bytes, or null. */
const bodyBytesOf = (request: Request): number | null => {
  try {
    return request.postDataBuffer()?.length ?? null;
  } catch {
    return null;
  }
};

/**
 * Note what happens to every request of a context. Registered after the routes of the context, so it is asked first: it
 * holds back a personal link, and, with the scope the sweep of the run has, a GET that would carry a secret of the run to a
 * host off the site, as the sweep and the sessions of the run do. So a pass here is a pass in the run.
 */
async function watchContext(context: BrowserContext, window: 1 | 2, scope: Pick<Scope, "hosts" | "siteHosts" | "runDir">, declared: readonly string[], runDir: string): Promise<Watch> {
  const watch: Watch = { seen: [], pending: [], heldHere: new WeakMap() };
  const shield = shieldForRun(runDir);
  const refuse = (route: Route): Promise<void> => (route.request().isNavigationRequest() ? route.fulfill({ status: 204, body: "" }) : route.abort("blockedbyclient")).catch(() => undefined);
  await context.route("**/*", async (route: Route) => {
    const request = route.request();
    if (!/^https?:/.test(request.url())) return route.fallback();
    if (shield?.touchesGuarded(request.url())) {
      watch.heldHere.set(request, "guarded");
      return refuse(route);
    }
    if (!SAFE.has(request.method()) || onSite(scope, request.url())) return route.fallback();
    if ((await secretLeavesRunNl(context, scope, request)) === null) return route.fallback();
    watch.heldHere.set(request, "undeclared");
    return refuse(route);
  });
  const note = async (request: Request, failure: string | null): Promise<void> => {
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return;
    }
    if (!/^https?:$/.test(url.protocol)) return;
    const method = request.method();
    // empty: without an answer the request is listed without a status
    const response = failure === null ? await request.response().catch(() => null) : null;
    const here = watch.heldHere.get(request);
    const held = here !== undefined || wasRefused(request) || (failure !== null && BLOCKED.test(failure));
    const entry: SeenRequest = { window, method, origin: url.origin, path: maskedPath(url, shield), fate: "read" };
    if (held) {
      if (here === "guarded") entry.fate = "guarded";
      else if (logsOut(url.href)) entry.fate = "logout";
      else if (here === "undeclared") entry.fate = "undeclared";
      else if (SAFE.has(method) || method === "OPTIONS") entry.fate = "held";
      else entry.fate = declared.includes(url.origin) ? "budget-write" : "undeclared";
      if (entry.fate === "undeclared" && (here === "undeclared" || (await secretLeavesRunNl(context, scope, request)) !== null || (shield !== null && (await carriesAlias(shield, request))))) entry.carriesLogin = true;
      // empty: a browser that is closing has no cookies to ask for; the request itself is listed all the same
      if (entry.fate === "undeclared" && (Object.keys(request.headers()).some((name) => name.toLowerCase() === "authorization" || TOKEN_NAME.test(name)) || (await context.cookies(url.href).catch(() => [])).length > 0)) entry.credentials = true;
    } else if (failure !== null) entry.fate = "failed";
    else {
      if (!SAFE.has(method)) {
        entry.fate = "read-rule";
        const rule = environmentReadOf(context, request)?.id ?? fixedReadFor(method, url.href, request.headers())?.id ?? readDecision(runReads(), method, url.href, request.headers(), null)?.rule.id;
        if (rule) entry.rule = rule;
      }
      if (response) entry.status = response.status();
      if (shield && (await carriesAlias(shield, request, true))) entry.aliasOutside = true;
    }
    if (isDataCall(request, url)) entry.dataCall = true;
    watch.seen.push(entry);
  };
  context.on("requestfinished", (request) => void watch.pending.push(note(request, null).catch(() => undefined)));
  context.on("requestfailed", (request) => void watch.pending.push(note(request, request.failure()?.errorText ?? "failed").catch(() => undefined)));
  return watch;
}

/**
 * Whether the page needs the answer to a request: a read rule of loep would let it through once its origin is declared
 * (a Connect read, the renewal of the login), or the page fetches it with an authorization header, as an API is read.
 * A picture, a ping, a beacon or a POST of a counter is no such call, also when it carries something of the login.
 */
function isDataCall(request: Request, url: URL): boolean {
  const headers = request.headers();
  if (environmentReadFor({ method: request.method(), url: url.href, headers, bodyBytes: bodyBytesOf(request) }, { origins: [url.origin], loggedIn: true })) return true;
  return ["fetch", "xhr"].includes(request.resourceType()) && SAFE.has(request.method()) && Object.keys(headers).some((name) => name.toLowerCase() === "authorization");
}

/** Whether a request carries an alias of the run; with `outsideOnly`, only one the boundary does not swap for its real value at that address. */
async function carriesAlias(shield: Shield, request: Request, outsideOnly = false): Promise<boolean> {
  const headers = await request.allHeaders().catch(() => request.headers());
  let body: string | null = null;
  try {
    body = request.postData();
  } catch {
    // A body that is no text holds no alias loep can name.
  }
  const parts = [request.url(), ...Object.values(headers), ...(body ? [body] : [])];
  const reaching = outsideOnly ? new Set(shield.reaching(request.url()).secrets.map((secret) => secret.alias)) : new Set<string>();
  return shield.secrets.some((secret) => !reaching.has(secret.alias) && parts.some((part) => part.includes(secret.alias)));
}

/** Open a page as the check of the login does, wait for the app to settle and stay a moment: why it fell back, or null. */
async function openPage(page: Page, mark: LoginMark, url: string, dwellMs: number): Promise<{ fellBackNl: string | null }> {
  await gotoEnd(page, url, { waitUntil: "load" });
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => undefined);
  await addressAfterLateRedirect(page, mark, url);
  await page.waitForTimeout(dwellMs);
  return { fellBackNl: loggedOutReasonNl(mark, { asked: url, final: page.url(), passwordField: await passwordFieldShows(page) }) };
}

/** Requests of one kind together, with how often they came. */
function grouped(seen: readonly SeenRequest[]): (SeenRequest & { count: number })[] {
  const groups = new Map<string, SeenRequest & { count: number }>();
  for (const entry of seen) {
    const key = JSON.stringify([entry.window, entry.method, entry.origin, entry.path, entry.fate, entry.rule ?? "", entry.status ?? 0, entry.aliasOutside ?? false, entry.carriesLogin ?? false, entry.credentials ?? false, entry.dataCall ?? false]);
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { ...entry, count: 1 });
  }
  return [...groups.values()];
}

const ISSUES = "https://github.com/NederlandseDigitaleDienst/loep/issues";
const REPORT_NL = `dit is een fout in loep, niet in jouw invoer. Meld het op ${ISSUES}, zonder de naam van de site`;

/** What the hints need to give a command that works as typed. */
export interface HintContext {
  runDir: string;
  mark: Pick<LoginMark, "origin" | "loginUrl" | "role">;
  /** The address the inventory starts at: that of the inventory, or else on the origin of the login (see `inventoryStartOf`). */
  siteUrl: string;
  /** The further origins the inventory is given: the site of the backlog when the login is on another origin. */
  alsoOrigins?: readonly string[];
  permission: WritePermission | null;
}

/** What the person types to log in again: `login` takes the page and the role of the login before. */
export const loginAgainNl = (hints: Pick<HintContext, "runDir">): string => `loep audit login --run ${hints.runDir}`;

/**
 * Where the inventory of a run starts: the address of its inventory, once there is one. Before that, the inventory has to
 * start on the origin of the login (it refuses any other): the address of the site in the backlog when it is on that
 * origin, else the origin of the login, with the site of the backlog as a further origin.
 */
export function inventoryStartOf(runDir: string, mark: Pick<LoginMark, "origin">, backlogUrl?: string | null): Pick<HintContext, "siteUrl" | "alsoOrigins"> {
  const path = join(runDir, "inventory.json");
  const inventory = existsSync(path) ? ((JSON.parse(readFileSync(path, "utf8")) as { baseUrl?: string }).baseUrl ?? null) : null;
  if (inventory) return { siteUrl: inventory };
  const backlog = backlogUrl === undefined ? siteUrlOfRun(runDir) : backlogUrl;
  if (backlog === null || new URL(backlog).origin === mark.origin) return { siteUrl: backlog ?? `${mark.origin}/` };
  return { siteUrl: `${mark.origin}/`, alsoOrigins: [new URL(backlog).origin] };
}

const localOrigin = (origin: string): boolean => isLocalHost(new URL(origin).hostname);

/** What a held call needs of an origin before it can go: the values of the login, and a write (anything but GET or HEAD). */
export interface Need {
  login: boolean;
  write: boolean;
}

/**
 * What the person types so that a held call can go, as a command that works as given and fixes it; or, when no command
 * of loep can, a sentence that says so. The values of a login only go to the site itself (also each --also-origin) and to
 * origins declared a test environment together with the site of the login. A site on this machine is never declared:
 * another address on this machine joins it with --also-origin, and a host elsewhere can never get its login values. A
 * run with a declaration adds to the declaration of the login (`writes --add-origin`, with `--origin` when there are more).
 */
export function declareNl(hints: HintContext, origin: string, need: Need): string {
  const { runDir, mark, siteUrl, permission } = hints;
  const site = new URL(siteUrl).origin;
  const further = hints.alsoOrigins ?? [];
  const inventory = `loep audit inventory ${siteUrl} --out ${runDir}${further.map((entry) => ` --also-origin ${entry}`).join("")}`;
  const declared = permission ? grantsOf(permission).filter((grant) => grant.declaredBy && !grant.local) : [];
  const withLogin = declared.find((grant) => grantOriginsOf(grant).includes(mark.origin));
  if (localOrigin(mark.origin)) {
    if (origin === site || origin === mark.origin) return `geef de inventaris toestemming om te versturen: ${inventory} --allow-writes`;
    if (localOrigin(origin)) {
      if (!isThisMachine(new URL(origin).hostname)) return `loep kan ${origin} niet naast een site op deze machine laten meedoen: alleen een adres op deze machine zelf kan dat. Draai deze dienst op localhost, of meld het op ${ISSUES}`;
      // As an origin of the site the host gets the values of the login; with a permission of its own it may get what only reads, such as Connect.
      const flags = [...((need.login || !need.write) && !further.includes(origin) ? [`--also-origin ${origin}`] : []), ...(need.write ? ["--allow-writes", `--test-environment ${origin}`] : [])];
      return `${need.login || !need.write ? "laat deze host meedoen als deel van de site (dan komen de pagina's van die host ook in de inventaris en in het rapport)" : "geef de inventaris toestemming om te versturen, ook naar deze host"}: ${inventory} ${flags.join(" ")}`;
    }
    if (need.login) return `loep kan dit hier niet: een waarde van de inlog van een site op deze machine gaat nooit naar ${origin}, een host elders. Draai de dienst ook op deze machine, of onderzoek de site op een testomgeving elders`;
    if (declared.length > 0) return `verklaar deze host erbij: loep audit writes --run ${runDir} --add-origin ${origin} --declared-by "<naam>, <functie>" --origin ${declared[0]!.origin}`;
    return `verklaar deze host bij de inventaris: ${inventory} --allow-writes --test-environment ${origin} --declared-by "<naam>, <functie>"`;
  }
  if (localOrigin(origin)) return `loep kan ${origin} niet bij een site op een andere machine laten meedoen: een lokaal adres verklaar je niet. Meld het op ${ISSUES} als de app dit echt nodig heeft`;
  if (withLogin) return `verklaar deze host erbij: loep audit writes --run ${runDir} --add-origin ${origin} --declared-by "<naam>, <functie>"${declared.length > 1 ? ` --origin ${withLogin.origin}` : ""}`;
  if (declared.length > 0 && !need.login) {
    const hint = `loep audit writes --run ${runDir} --add-origin ${origin} --declared-by "<naam>, <functie>" --origin ${declared[0]!.origin}`;
    return `verklaar deze host erbij (de waarden van de inlog gaan daar niet heen): ${hint}`;
  }
  const environments = [...new Set([site, mark.origin, origin])].map((entry) => `--test-environment ${entry}`).join(" ");
  const command = `${inventory} ${environments} --declared-by "<naam>, <functie>"`;
  // A declaration without the site of the login cannot be extended to carry its values: they go only where the login was declared.
  return declared.length > 0
    ? `de waarden van de inlog gaan alleen naar hosts die samen met ${mark.origin} verklaard zijn, en de verklaring van deze run heeft die niet; verklaar de testomgeving opnieuw bij de inventaris: ${command}`
    : `verklaar de testomgeving bij de inventaris: ${command}`;
}

/** Whether a request is the renewal of a login. */
const renews = (entry: SeenRequest): boolean => !SAFE.has(entry.method) && (entry.rule === "login-refresh" || /(?:^|\/)(?:refresh|token)$/i.test(entry.path));

const exampleNl = (entries: readonly SeenRequest[]): string => {
  const first = entries[0]!;
  return `${first.method} ${first.path}`;
};

const HOLD_HERE_NL = "loep houdt dit tegen; hoort deze host bij de testomgeving, verklaar hem dan";

export interface ProblemInput {
  hints: HintContext;
  declared: readonly string[];
  sites: readonly string[];
  pages: CheckLoginResult["pages"];
  seen: readonly SeenRequest[];
}

export function problemsOf(input: ProblemInput): Problem[] {
  const problems: Problem[] = [];
  const { hints, declared, sites, pages, seen } = input;
  const declare = (origin: string, entries: readonly SeenRequest[]): string =>
    declareNl(hints, origin, { login: entries.some((entry) => entry.carriesLogin || entry.aliasOutside), write: entries.some((entry) => !SAFE.has(entry.method)) });
  const loginAgain = loginAgainNl(hints);

  for (const page of pages.filter((entry) => entry.unreachableNl)) {
    problems.push({ kind: "unreachable", blocks: true, textNl: `${page.url} is niet te openen vanaf deze machine (${page.unreachableNl}).`, doNl: "controleer of deze machine de site kan bereiken, bijvoorbeeld via VPN of een toegestaan IP-adres, en draai check-login opnieuw" });
  }

  const first = pages.filter((page) => page.window === 1 && page.fellBackNl);
  const heldRenewal = seen.find((entry) => entry.window === 1 && renews(entry) && entry.fate !== "read" && entry.fate !== "read-rule" && entry.fate !== "failed");
  if (first.length > 0) {
    const page = first[0]!;
    const cause = heldRenewal ? ` loep hield de vernieuwing van de inlog tegen: ${heldRenewal.method} ${heldRenewal.origin}${heldRenewal.path}.` : "";
    const doNl = !heldRenewal ? `log opnieuw in: ${loginAgain}` : heldRenewal.fate === "undeclared" ? declare(heldRenewal.origin, [heldRenewal]) : REPORT_NL;
    problems.push({ kind: "fell-back", blocks: true, textNl: `De inlog houdt niet in een nieuw browservenster van loep: ${page.url} viel terug op het inlogscherm (${page.fellBackNl}).${cause}`, doNl });
  }

  const second = pages.find((page) => page.window === 2 && page.fellBackNl);
  if (second && first.length === 0) {
    const renewed = seen.some((entry) => entry.window === 1 && renews(entry) && entry.fate === "read-rule");
    problems.push({
      kind: "second-window",
      blocks: true,
      textNl: renewed
        ? "Deze site vervangt de inlog bij elke vernieuwing. Het eerste venster vernieuwde de inlog, en daarna viel een tweede venster met dezelfde opgeslagen inlog terug op het inlogscherm. Elk venster van loep begint met die opgeslagen inlog, dus de run zou na de eerste vernieuwing overal uitgelogd zijn. Ook de opgeslagen inlog geldt nu niet meer."
        : `Een tweede venster met dezelfde opgeslagen inlog viel terug op het inlogscherm (${second.fellBackNl}), terwijl het eerste ingelogd bleef.`,
      doNl: renewed
        ? `log opnieuw in (${loginAgain}) en vraag de beheerder om een sessie voor het testaccount die bij vernieuwen niet wisselt`
        : `log opnieuw in (${loginAgain}); valt het tweede venster daarna weer terug, vraag de beheerder dan of het testaccount meer sessies tegelijk mag hebben`,
    });
  }

  // Held because the origin is no part of the test environment. Only a call whose answer the page needs, or the renewal of
  // the login, leads to declaring a host: a declared origin gets the values of the login. Carrying something of the login
  // alone is no reason; a counter or a pixel that does, is exactly what loep should hold back.
  const held = new Map<string, SeenRequest[]>();
  for (const entry of seen.filter((candidate) => candidate.fate === "undeclared" && candidate.method !== "OPTIONS")) held.set(entry.origin, [...(held.get(entry.origin) ?? []), entry]);
  for (const [origin, entries] of held) {
    const needed = entries.filter((entry) => entry.dataCall || renews(entry));
    if (needed.length > 0) {
      problems.push({
        kind: "undeclared",
        blocks: true,
        textNl: `De app ${needed.some(renews) ? "vernieuwt de inlog" : "haalt gegevens op"} bij ${origin} (${needed.length}x, zoals ${exampleNl(needed)}), en die origin is niet samen met de site van de inlog als testomgeving verklaard. loep hield dat tegen, ook in de run: ${needed.some(renews) ? "de inlog verloopt dan" : "wat daar vandaan komt, blijft leeg"}.`,
        doNl: declare(origin, needed),
      });
    } else if (sites.includes(origin)) {
      problems.push({
        kind: "held-elsewhere",
        blocks: false,
        textNl: `loep hield ${entries.length} verzoeken naar de site zelf tegen die iets kunnen wijzigen, zoals ${exampleNl(entries)}. Zonder verklaarde testomgeving gaat er niets heen; met een verklaring gaan ze in de run van het verzendbudget af.`,
        doNl: `niets als de pagina's zonder werken; anders ${declare(origin, entries)}`,
      });
    } else {
      const login = entries.some((entry) => entry.carriesLogin);
      const credentials = entries.some((entry) => entry.credentials);
      problems.push({
        kind: "held-elsewhere",
        blocks: false,
        textNl: credentials
          ? `${origin} kreeg ${entries.length} verzoeken niet, zoals ${exampleNl(entries)}. Er ging een cookie of een header voor een inlog mee, dus misschien heeft de app het antwoord nodig. loep ziet dat niet zeker: werkt een pagina daardoor niet, dan hoort deze host waarschijnlijk bij de testomgeving.`
          : `${origin} kreeg ${entries.length} verzoeken niet, zoals ${exampleNl(entries)}. ${login ? "Ze droegen iets van de inlog" : "Er ging niets van de inlog mee"}, en de pagina lijkt het antwoord niet nodig te hebben, zoals bij een teller of een pixel.`,
        doNl: HOLD_HERE_NL,
      });
    }
  }

  const aliased = new Map<string, SeenRequest[]>();
  for (const entry of seen.filter((candidate) => candidate.aliasOutside)) aliased.set(entry.origin, [...(aliased.get(entry.origin) ?? []), entry]);
  for (const [origin, entries] of aliased) {
    const statuses = [...new Set(entries.map((entry) => entry.status).filter((status): status is number => status !== undefined))];
    const answered = statuses.length > 0 ? `. De host antwoordde met ${statuses.join(" en ")}` : "";
    const write = entries.some((entry) => !SAFE.has(entry.method));
    if (declared.includes(origin) && !localOrigin(hints.mark.origin)) {
      problems.push({ kind: "alias", blocks: true, textNl: `Een waarde van de inlog ging naar ${origin} als vervanging van loep, niet als de echte waarde${answered}. Die host is verklaard.`, doNl: REPORT_NL });
    } else if (declared.includes(origin)) {
      problems.push({ kind: "alias", blocks: true, textNl: `Een waarde van de inlog ging naar ${origin} als vervanging van loep, niet als de echte waarde${answered}. De waarden van de inlog van een site op deze machine gaan alleen naar de site zelf, niet naar een host die alleen toestemming heeft om iets te ontvangen.`, doNl: declareNl(hints, origin, { login: true, write }) });
    } else if (entries.some((entry) => entry.dataCall)) {
      problems.push({ kind: "alias", blocks: true, textNl: `De app haalt gegevens op bij ${origin} met een waarde van de inlog, maar die kwam aan als vervanging van loep${answered}. De echte waarde gaat alleen naar een verklaarde testomgeving.`, doNl: declareNl(hints, origin, { login: true, write }) });
    } else {
      problems.push({ kind: "held-elsewhere", blocks: false, textNl: `Een waarde van de inlog ging naar ${origin} als vervanging van loep${answered}. De echte waarde gaat daar niet heen, en de pagina lijkt het antwoord niet nodig te hebben.`, doNl: HOLD_HERE_NL });
    }
  }

  const budget = grouped(seen.filter((entry) => entry.fate === "budget-write").map((entry) => ({ ...entry, window: 1 as const })));
  if (budget.length > 0) {
    const total = budget.reduce((sum, entry) => sum + entry.count, 0);
    const list = budget.map((entry) => `${entry.method} ${entry.origin}${entry.path} (${entry.count}x)`).join(", ");
    problems.push({
      kind: "budget",
      blocks: true,
      textNl: `${total} verzoeken bij het openen van de pagina's vallen onder geen leesregel van loep. In de run gaan ze van het verzendbudget af, elke keer dat een pagina opent: ${list}. Hier zijn ze tegengehouden.`,
      doNl: `leest de app hier alleen, dan is dit een fout in loep: meld het op ${ISSUES} zonder de naam van de site. Verstuurt de pagina bij het openen echt iets, laat die pagina's dan weg met --exclude-path bij de inventaris`,
    });
  }

  const failing = grouped(seen.filter((entry) => (entry.status ?? 0) >= 400 && !entry.aliasOutside).map((entry) => ({ ...entry, window: 1 as const })));
  if (failing.length > 0) {
    problems.push({
      kind: "error-answers",
      blocks: false,
      textNl: `De site antwoordde met een fout op: ${failing.map((entry) => `${entry.method} ${entry.origin}${entry.path} (${entry.status})`).join(", ")}.`,
      doNl: `open dezelfde pagina in je eigen browser. Gaat het daar goed, dan is dit een fout in loep: meld het op ${ISSUES} zonder de naam van de site`,
    });
  }
  return problems;
}

const RULE_NL: Record<string, (count: number) => string> = {
  "login-refresh": (count) => `de inlog ${count}x vernieuwd`,
  "connect-rpc-read": (count) => `${count}x gelezen met Connect`,
};

/** The line about what went out: honest about what a read rule of loep sent, and about what went without one. */
export function sentNl(seen: readonly SeenRequest[], held: number): string {
  const byRule = new Map<string, number>();
  let without = 0;
  for (const entry of seen.filter((candidate) => candidate.fate === "read-rule")) {
    if (entry.rule === undefined) without++;
    else byRule.set(entry.rule, (byRule.get(entry.rule) ?? 0) + 1);
  }
  const byRules = [...byRule].map(([rule, count]) => RULE_NL[rule]?.(count) ?? `${count}x doorgelaten door de leesregel ${rule}`);
  const sent = [
    ...(byRules.length > 0 ? [`onder een leesregel van loep: ${byRules.join(" en ")}`] : []),
    ...(without > 0 ? [`zonder leesregel: ${without}x, zoals de robotcontrole van Cloudflare`] : []),
  ];
  return `Niets verstuurd dat van het verzendbudget afgaat${sent.length > 0 ? `. Wel verstuurd ${sent.join("; en ")}` : ""}${held > 0 ? `. Tegengehouden: ${held} verzoeken of berichten` : ""}`;
}

/** A run without a login: nothing to try, which blocks the inventory behind a login as any other problem does (exit 1, not 2). */
export class NoLoginError extends Error {}

/** The dry run of the login of a run. Sends only what a read rule of loep lets through, and takes nothing from the budget. */
export async function checkLogin(options: CheckLoginOptions): Promise<CheckLoginResult> {
  const runDir = options.run;
  const permission = writesForRun(runDir);
  // A site elsewhere without a declared test environment: loep opens no page behind its login, and the inventory refuses the run.
  const stored = loginForRun(runDir);
  const refusal = stored ? loginRefusalNl(stored.origin, testEnvironmentsOf(permission)) : null;
  if (stored && refusal) {
    const hints: HintContext = { runDir, mark: stored, ...inventoryStartOf(runDir, stored), permission };
    return {
      run: runDir,
      ok: false,
      pages: [],
      checks: [{ ok: false, textNl: "De site van de inlog is geen verklaarde testomgeving, dus loep opent geen pagina's achter de inlog" }],
      problems: [{ kind: "no-test-environment", blocks: true, textNl: `${stored.origin} staat niet op deze machine, en de run heeft geen verklaarde testomgeving met die origin. Achter een inlog verandert bijna elke klik iets, dus loep opent de pagina's niet, en de inventaris weigert de run zo ook.`, doNl: declareNl(hints, stored.origin, { login: true, write: false }) }],
      requests: [],
      socketFramesHeld: 0,
    };
  }
  setRunLogin(runDir);
  const mark = runLoginMark();
  if (!mark) throw new NoLoginError(`deze run heeft geen inlog. Log eerst in: loep audit login --run ${runDir} --url <inlogpagina>`);
  // As every command of the run, but without its logs: the dry run leaves the run as it was.
  setRunWrites(permission ? writeAccess(runDir, permission, "check-login") : null);
  setRunReads(approvedReads(runDir), null, null);
  const declared = runWrites()?.origins ?? [];
  // The site as the inventory will have it: its own inventory, or the origin it will start at, which is that of the login.
  // The site of the backlog is only in the hints: its origin gets values of the login once the person gives it to the inventory.
  const start = inventoryStartOf(runDir, mark);
  const startOrigin = new URL(start.siteUrl).origin;
  const sites = [...new Set([...siteOriginsOfRun(runDir), startOrigin, mark.origin])];
  // The scope of the sweep, from the inventory; before it, the site of the login alone, as the inventory will set it.
  setRunScope(runDir);
  const siteHosts = sites.map((origin) => scopeHost(new URL(origin)));
  const scope = runScope() ?? { hosts: siteHosts, siteHosts, runDir };
  const pages = pagesToCheck(runDir, mark, options.urls ?? [], options.maxInventoryPages ?? DEFAULT_INVENTORY_PAGES);
  const dwellMs = options.dwellMs ?? DEFAULT_DWELL_MS;
  const browser = options.browser ?? (await launchBrowser());
  let forget = (): void => undefined;
  const opened: CheckLoginResult["pages"] = [];
  const seen: SeenRequest[] = [];
  let socketFramesHeld = 0;
  let secondTested = false;
  try {
    forget = announceSiteOrigins(runDir, [startOrigin]);
    for (const window of [1, 2] as const) {
      // The second window only asks whether the stored session still holds after the first one used it; it has nothing to say when the first fell back.
      if (window === 2 && opened.some((page) => page.url === mark.landingUrl && (page.fellBackNl || page.unreachableNl))) break;
      secondTested = window === 2;
      const guard: WriteGuard = { active: true, blocked: 0 };
      const watch = await withPages(null, async () => {
        const context = await loginCheckContext(browser, guard);
        const watching = await watchContext(context, window, scope, declared, runDir);
        let page = await openTab(context);
        for (const url of window === 1 ? pages : [mark.landingUrl]) {
          const visit = await tryPages(PAGE_LIMITS_MS.login + dwellMs, () => openPage(page, mark, url, dwellMs), page);
          opened.push({ url, window, ...(visit.ok ? visit.value : { fellBackNl: null, unreachableNl: visit.error ? errorWithoutAddressNl(visit.error) : visit.reason }) });
          if (page.isClosed()) page = await openTab(context);
        }
        await Promise.allSettled(watching.pending);
        return watching;
      });
      // Closing the pages ends what was still under way: those notes come in now.
      await Promise.allSettled(watch.pending);
      socketFramesHeld += guard.blocked;
      seen.push(...watch.seen);
    }
  } finally {
    setRunScope(null);
    forget();
    if (!options.browser) await browser.close().catch(() => undefined);
  }
  const hints: HintContext = { runDir, mark, ...start, permission };
  const problems = problemsOf({ hints, declared, sites, pages: opened, seen });
  const has = (kind: Problem["kind"]): boolean => problems.some((problem) => problem.kind === kind && problem.blocks);
  const held = seen.filter((entry) => !["read", "read-rule", "failed"].includes(entry.fate)).length + socketFramesHeld;
  const firstFails = has("fell-back") || has("unreachable");
  const checks: CheckItem[] = [
    { ok: !firstFails, textNl: firstFails ? "De inlog houdt niet in een nieuw browservenster van loep" : "De inlog houdt in een nieuw browservenster van loep" },
    secondTested
      ? { ok: !has("second-window"), textNl: has("second-window") ? "Een tweede venster met dezelfde inlog valt terug op het inlogscherm" : "De inlog houdt ook in een tweede venster, na het eerste" }
      : { ok: null, textNl: "Een tweede venster met dezelfde inlog: niet getoetst, want het eerste viel al terug" },
    // What loep can see: an authorized fetch, a call a read rule knows, or a renewal of the login. Not whether a page works without what was held.
    { ok: !has("undeclared"), textNl: has("undeclared") ? "De app haalt gegevens op of vernieuwt de inlog bij een host buiten de testomgeving" : "Geen gegevensverzoek met de inlog en geen vernieuwing van de inlog ging naar een host buiten de testomgeving" },
    { ok: !has("alias"), textNl: has("alias") ? "Een waarde van de inlog komt niet echt aan bij de host die erom vraagt" : "Waarden van de inlog komen echt aan waar de app ze nodig heeft" },
    { ok: !has("budget"), textNl: has("budget") ? "Gewoon kijken kost in de run al verzendbudget" : "Gewoon kijken kost geen verzendbudget" },
    { ok: true, textNl: sentNl(seen, held) },
  ];
  return { run: runDir, ok: !problems.some((problem) => problem.blocks), pages: opened, checks, problems, requests: grouped(seen), socketFramesHeld };
}

const FATE_NL: Record<Fate, string> = {
  read: "gelezen",
  "read-rule": "verstuurd onder een leesregel",
  "budget-write": "zou van het verzendbudget afgaan",
  undeclared: "tegengehouden: geen verklaarde testomgeving",
  logout: "tegengehouden: logt uit",
  guarded: "tegengehouden: persoonlijke link",
  held: "tegengehouden door de run",
  failed: "mislukt in het netwerk",
};

const markOf = (ok: boolean | null): string => (ok === null ? "– niet getoetst" : ok ? "✓ goed" : "✗ fout");

/** The result for a person: a checklist, then each problem with what to do. With `details` every request too. */
export function checkLoginNl(result: CheckLoginResult, details = false): string {
  const lines = ["Proef van de inlog", "", ...result.checks.map((check) => `${markOf(check.ok)}: ${check.textNl}`)];
  if (result.problems.length > 0) {
    lines.push("", result.ok ? "Om naar te kijken:" : "Eerst oplossen:");
    for (const problem of result.problems) lines.push("", `${problem.blocks ? "✗ blokkeert" : "opmerking"}: ${problem.textNl}`, `  Wat je doet: ${problem.doNl}`);
  }
  if (details) {
    lines.push("", "Alle verzoeken (methode, adres zonder query, wat loep deed):");
    for (const entry of result.requests) lines.push(`  venster ${entry.window}: ${entry.method} ${entry.origin}${entry.path}: ${FATE_NL[entry.fate]}${entry.rule ? ` (${entry.rule})` : ""}${entry.status ? `, antwoord ${entry.status}` : ""}${entry.aliasOutside ? ", met een vervanging van loep" : ""}${entry.count > 1 ? `, ${entry.count}x` : ""}`);
  }
  lines.push("", result.ok ? "Niets houdt de inventaris tegen." : `Los de punten hierboven op en draai daarna opnieuw: loep audit check-login --run ${result.run}`);
  return `${lines.join("\n")}\n`;
}
