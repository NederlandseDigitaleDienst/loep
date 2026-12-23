import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContext, Page, Response } from "playwright";
import { launchBrowser, newContext, setTestEnvironment } from "../browser/session.ts";
import { cookieFits, landingFellBack, LOGIN_SESSION_FILE, loginCookieHeader, markOf, readLoginFile, siteOriginOfRun } from "../lib/login.ts";
import { approvedReads } from "../lib/sitemodel.ts";
import { trialFetch } from "../lib/writes.ts";
import { PROBE_SECONDS, REFUSAL_STATUSES, type ProbeAnswer } from "./blockade.ts";
import { guardContext, guardRedirects, guardRedirectsByRoute, onSite, scopeForRun, watchSentAway, type Guard, type Scope } from "./safety.ts";

/**
 * How long the visit waits for a check against robots to let the browser through. Such a check answers first with a
 * page of its own and loads the page itself after a few seconds; a session waits for it too, as it lets the check
 * pass. A check that does not clear in this time refuses the run as far as the visit can tell.
 */
export const CHALLENGE_WAIT_SECONDS = 15;

/**
 * Titles of a page that a check against robots or a firewall shows instead of the page of the site. They are the
 * texts the common services put in the title; a site does not name its own page like this.
 */
const CHALLENGE_TITLES = [/^just a moment\b/i, /^attention required\b/i, /^checking (your|if the site connection is) /i, /^een ogenblik geduld\b/i, /^ddos-guard\b/i, /^access denied$/i, /^request rejected$/i];

/** How long the visit gives an answer that came to be parsed, so its title can be read. */
const PARSE_SECONDS = 10;

/**
 * The longest a whole visit may take: the navigation, the parsing and the wait for a check, and a little more. A page
 * whose script keeps the browser busy can hold up reading its title for ever; the probe of a session process would
 * then never end, and the pause of the site with it.
 */
const VISIT_SECONDS = PROBE_SECONDS + PARSE_SECONDS + CHALLENGE_WAIT_SECONDS + 5;

/**
 * The headers of the plain request: a fetch of node announces itself as such, and a firewall that looks at the
 * visitor can drop it without an answer while it lets a browser through. Without an answer the probe would take the
 * site for gone and never ask the browser. The header says a Chromium as the sessions use.
 */
const REQUEST_HEADERS: Record<string, string> = {
  "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "accept-language": "nl-NL,nl;q=0.9,en;q=0.8",
};

/** What a visit got: the status of the document and its headers, and the title of the page; a status of null when nothing came. */
export interface Visit {
  status: number | null;
  headers: Record<string, string>;
  title: string;
}

/** Whether a page is a check against robots: the header Cloudflare sets on one, or a title such a check uses. */
export function isChallengePage(visit: Visit): boolean {
  if ((visit.headers["cf-mitigated"] ?? "").toLowerCase() === "challenge") return true;
  const title = visit.title.trim();
  return CHALLENGE_TITLES.some((pattern) => pattern.test(title));
}

/**
 * Whether a session that opens this address now gets a page it can measure. No answer, a server that is busy or down
 * (429 or 5xx), a refusal (401 or 403 without a login challenge) and a check against robots are not. Any other answer
 * is the site, also a 404: that address is gone, but the site answers the browser.
 */
export function visitAllows(visit: Visit): boolean {
  if (visit.status === null) return false;
  // A server, or the gateway in front of it, that is still busy or down: no page a session could measure.
  if (visit.status === 429 || visit.status >= 500) return false;
  // A login challenge is the site asking for credentials, not a firewall that refuses the visitor.
  if (REFUSAL_STATUSES.has(visit.status) && visit.headers["www-authenticate"] === undefined) return false;
  // What the guard answers for a navigation it held back: nothing came from the site.
  if (visit.status === 204) return false;
  return !isChallengePage(visit);
}

/** Whether a plain request gets any answer at all: a connection that fails or no answer in time says the site is really down. */
async function answersAtAll(url: string): Promise<boolean> {
  try {
    const cookie = loginCookieHeader(url);
    const response = await trialFetch(url, { redirect: "manual", signal: AbortSignal.timeout(PROBE_SECONDS * 1000), headers: { ...REQUEST_HEADERS, ...(cookie ? { cookie } : {}) } });
    await response.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

/** The scope of the run for the visit, without any permission to send: the visit only reads. A run without an inventory gets the host of the address. */
async function readOnlyScope(runDir: string, url: string, given?: Scope): Promise<Scope> {
  const host = new URL(url).host;
  const scope: Scope = given ?? (await scopeForRun(runDir, {}).catch((): Scope => ({ hosts: [host], siteHosts: [host], baseUrl: null, runDir, strict: false })));
  const { writes: _writes, ...readOnly } = scope;
  return readOnly;
}

/**
 * The document a page ended on: the last answer to a navigation of its main frame that is no redirect. A 204 is left
 * out: it replaces no document, and it is what the guard answers for a form the page tried to send.
 */
function watchDocument(page: Page): () => Response | null {
  let last: Response | null = null;
  page.on("response", (response) => {
    try {
      if (response.frame() === page.mainFrame() && response.request().isNavigationRequest() && !(response.status() >= 300 && response.status() < 400) && response.status() !== 204) last = response;
    } catch {
      // A response without a frame, such as one for a worker: not the document.
    }
  });
  return () => last;
}

async function visitOf(page: Page, response: Response | null): Promise<Visit> {
  return { status: response?.status() ?? null, headers: response?.headers() ?? {}, title: await page.title().catch(() => "") };
}

/**
 * One navigation as a session makes it: a context with the profile of the run (its login, its language and time
 * zone, the boundary around its secrets) and the guard of a session, which lets only reads through and nothing
 * outside the scope. The blockade of the run is left out of this one context, or it would refuse the visit that
 * asks whether the pause can end. Nothing that could change the site goes out.
 */
export async function visitInBrowser(browser: Browser, runDir: string, url: string, scope?: Scope): Promise<Visit> {
  const context = await newContext(browser, { writes: null, reads: [], runDir, withoutBlockade: true });
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`het bezoek duurde langer dan ${VISIT_SECONDS} seconden`)), VISIT_SECONDS * 1000);
  });
  try {
    return await Promise.race([visitOn(browser, context, runDir, url, scope), deadline]);
  } finally {
    clearTimeout(timer);
    await context.close().catch(() => undefined);
  }
}

/** The visit itself, on a context the caller closes. */
async function visitOn(browser: Browser, context: BrowserContext, runDir: string, url: string, scope?: Scope): Promise<Visit> {
  const guard: Guard = { blocked: [], outsideScopeLoaded: {} };
  const readOnly = await readOnlyScope(runDir, url, scope);
  await guardContext(context, readOnly, guard, []);
  const page = await context.newPage();
  // Pausing a response needs Chromium's protocol; another browser gets the same watch through its routes, as in a session.
  if (browser.browserType().name() === "chromium") await guardRedirects(page, readOnly, guard);
  else await guardRedirectsByRoute(context, readOnly, guard);
  const document = watchDocument(page);
  // Committed is enough to know the answer; the document is then given a moment to be parsed, for its title. A page
  // that sends a form by itself as it loads starts a navigation the guard holds back, and that should not cost the
  // whole time of the probe.
  const response = await page.goto(url, { waitUntil: "commit", timeout: PROBE_SECONDS * 1000 }).catch(() => null);
  await page.waitForLoadState("domcontentloaded", { timeout: PARSE_SECONDS * 1000 }).catch(() => undefined);
  let visit = await visitOf(page, document() ?? response);
  // A check against robots lets a browser through after a few seconds, as it would a session: wait for that, a while.
  const until = Date.now() + CHALLENGE_WAIT_SECONDS * 1000;
  while (visit.status !== null && isChallengePage(visit) && Date.now() < until) {
    await page.waitForTimeout(500).catch(() => undefined);
    visit = await visitOf(page, document() ?? response);
  }
  return visit;
}

/**
 * Whether the login session a run has now still holds: one visit to the page the person pointed at when logging in, with the
 * guard of a session and by the same rule as after every page a session opens. It never logs in: a login party that still knows
 * the browser would do that by itself, so only what belongs to the site goes along, and a page that is sent off the site is
 * stopped before that request leaves and counts as a session that ran out. Null when the page could not be opened, and when
 * the site answered with an error page: that is no login screen, and no page behind the login either.
 */
export async function loginHolds(runDir: string): Promise<boolean | null> {
  const path = join(runDir, LOGIN_SESSION_FILE);
  if (!existsSync(path)) return false;
  const session = readLoginFile(path, siteOriginOfRun(runDir));
  const mark = markOf(session);
  // The hosts of the site itself: a window of another party is in the scope of a run too, and that party may be the one that logs in.
  const full = await scopeForRun(runDir, { scopeUrl: mark.landingUrl });
  const { writes, ...readOnly } = full;
  const hosts = full.siteHosts ?? full.hosts;
  const scope: Scope = { ...readOnly, hosts, siteHosts: hosts };
  // A test environment a person declared may have its API on a host of its own, with a cookie of its own.
  const names = [...hosts.map((host) => `http://${host}`), ...(writes?.origins ?? [])].map((origin) => new URL(origin).hostname);
  const storageState = {
    cookies: session.storageState.cookies.filter((cookie) => names.some((name) => cookieFits(cookie.domain, name))),
    origins: session.storageState.origins.filter((entry) => onSite(scope, entry.origin)),
  };
  const browser = await launchBrowser();
  try {
    const context = await newContext(browser, { storageState, writes: null, runDir, withoutBlockade: true });
    // Nothing may be sent, but an app that renews its login with a request has to be able to, as in a session.
    if (writes) setTestEnvironment(context, { origins: writes.origins, loggedIn: true });
    const guard: Guard = { blocked: [], outsideScopeLoaded: {} };
    await guardContext(context, scope, guard, approvedReads(runDir));
    const page = await context.newPage();
    if (browser.browserType().name() === "chromium") await guardRedirects(page, scope, guard);
    else await guardRedirectsByRoute(context, scope, guard);
    const sentAway = watchSentAway(page, scope, guard, mark.landingUrl);
    const document = watchDocument(page);
    const fellBack = await landingFellBack(page, mark).catch((error: Error) => error);
    if (sentAway() || typeof fellBack === "string") return false;
    return fellBack !== null || (document()?.status() ?? 0) >= 400 ? null : true;
  } catch {
    return null;
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** Where a visit can be made: the browser of a session process, or one this probe starts and closes itself. */
export interface ProbeBrowser {
  browser?: Browser;
  scope?: Scope;
  /** Start a browser when none is given; a test can make this fail. */
  launch?: () => Promise<Browser>;
}

/**
 * Ask whether the site is back, the way the run will use it: first one plain request, which says cheaply whether the
 * site answers at all. No answer: the site is still down, and no browser is started. An answer: one navigation in a
 * browser, as a session makes it, decides. A site that lets a plain request through and refuses the browser (403, 503,
 * 429, a check against robots) is not back. Only when the browser itself fails does the plain request decide, and the
 * answer says so, so the run notes that the site was found back outside the browser (#793).
 */
export async function probeInBrowser(runDir: string, url: string, where: ProbeBrowser = {}): Promise<ProbeAnswer> {
  if (!(await answersAtAll(url))) return { back: false, by: "request" };
  let browser = where.browser;
  let own = false;
  if (!browser) {
    try {
      browser = await (where.launch ?? launchBrowser)();
      own = true;
    } catch {
      return { back: true, by: "request" };
    }
  }
  try {
    const visit = await visitInBrowser(browser, runDir, url, where.scope);
    return { back: visitAllows(visit), by: "browser" };
  } catch {
    // The browser itself failed, not the site: a navigation that gets no answer is caught in the visit. The plain
    // request answered, and is then better than nothing; the answer says it came from outside the browser.
    return { back: true, by: "request" };
  } finally {
    if (own) await browser.close().catch(() => undefined);
  }
}
