import { fileURLToPath } from "node:url";
import { timelineBound } from "../lib/timeline.ts";
import { chromium, type APIResponse, type Browser, type BrowserContext, type Page, type Request, type Response, type Route } from "playwright";
import type { Crowd } from "../lib/atonce.ts";
import { applyChange, changeCovers, changeOfRun, recordAttempts, type Change } from "../lib/change.ts";
import { isPrivateHost } from "../lib/origins.ts";
import { CHALLENGE_RULE, isChallenge, servedByCloudflare } from "../lib/challenge.ts";
import { installBans } from "./bans.ts";
import { LoginExpired, loginForRun, logsOut, registerSessionSecrets, runLoginMark, runLoginState, runOfLogin, sessionWithAliases, throwIfLoginExpired, watchLogin } from "../lib/login.ts";
import { environmentReadFor, inTestEnvironment, type EnvironmentRead, type TestEnvironment } from "../lib/environment-reads.ts";
import { recordReceived } from "../lib/received.ts";
import { addressOf, fixedReadFor, fixedReadRefusalNl, noteFixedRead, noteRefusedRead, readDecision, readRuleFor, runReads, siteReadFor, type FixedRead, type ReadRequest } from "../lib/reads.ts";
import { claimInTurn, claimLink, isThisMachine, isWriteOrigin, runWrites, testEnvironmentsForRun, SocketFrames, type PassedWrite, type SendDeadline, type WriteAccess } from "../lib/writes.ts";
import { NO_ANSWER } from "../lib/no-answer.ts";
import { OriginBlocked, REFUSAL_STATUSES, runBlockade, throwIfSiteUnavailable } from "../session/blockade.ts";
import { excludedPageNl, guardSecretRedirects, loginScopeOf, siteHostsOfRun, MESSAGE_VALUES, noteRefusedByBlockade, onSite, runHasSecrets, runScope, secretLeavesRunNl, secretRedirectsWatched } from "../session/safety.ts";
import { answerRefusalNl, httpRecordings, httpReplayNl, httpSendOf, keptHeaders, playRecording, socketRecordings, type HttpRecordings, type PassedReplay, type Recorder } from "../lib/recordings.ts";
import { shieldForRun, type Shield } from "../lib/secrets.ts";
import { readableFrame } from "./call.ts";
import { refusedByBrowser, type ClipboardWrite } from "./clipboard.ts";
import { frameAsPage } from "./frame.ts";
import { holdsConnection, holdsFrame } from "./hold.ts";
import { gotoEnd, ONWARD_HEADER, onwardPage, passOnwardPage, REFUSED_ANSWER } from "./onward.ts";
import { boundaryForContext, markInsideBoundary, shieldedFetch, shieldOf } from "./boundary.ts";
import { privateFromPublicSite } from "../lib/origins.ts";
import { answerWorkerScript, asksWorkerScript, socketWantedBy, watchWorkers } from "./workers.ts";
import { pictureDone, pictureTurn } from "./pictures.ts";
import { scriptsInFlight, trackRequests, waitForQuietNetwork, type SettleNote } from "./settle.ts";

/** The read-only helper library that is injected into every page under test. */
export const INPAGE_PATH = fileURLToPath(new URL("./inpage.js", import.meta.url));

export type ColorScheme = "light" | "dark";

/**
 * Fixed rendering conditions. Anything that can change what a page looks like or
 * how a script behaves is pinned here and recorded in the manifest, so two runs
 * on the same commit see the same page.
 */
export const RENDERING = {
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
  locale: "nl-NL",
  timezoneId: "Europe/Amsterdam",
  reducedMotion: "reduce",
  navigationTimeoutMs: 45_000,
  settleTimeoutMs: 10_000,
} as const;

/**
 * The longest pause the site asked for that a request of a page waits out in the route: well within the time a navigation
 * has, so the page that asked still loads. A longer one refuses the request, and the page notes it as not arrived.
 */
export const PAUSE_IN_PAGE_SECONDS = RENDERING.navigationTimeoutMs / 3000;

export interface ContextOptions {
  colorScheme?: ColorScheme;
  viewport?: { width: number; height: number };
  deviceScaleFactor?: number;
  reducedMotion?: "reduce" | "no-preference";
  /**
   * The one origin that may be written to, on a declared test environment. Left out, the
   * permission of the run applies (see `setRunWrites`); null refuses every write whatever the run says.
   */
  writes?: WriteAccess | null;
  /** The read requests that may pass although they are a POST (see `ReadRequest`). Left out, those of the run apply (see `setRunReads`). */
  reads?: readonly ReadRequest[];
  /** Start with these cookies and stored values instead of the session of the run: the watch on the session keeps the copy it began with. */
  storageState?: Awaited<ReturnType<BrowserContext["storageState"]>>;
  /** The run this context belongs to, when the process does not know it otherwise: a session process. A run with secrets has its boundary around every context. */
  runDir?: string;
  /**
   * Leave the blockade of the run out of this context: for the one visit that asks after a pause whether the site is
   * back. The blockade refuses everything during the pause, that visit too, and would ask the site again itself.
   */
  withoutBlockade?: boolean;
}

/**
 * Let a request through that may pass although it is not a GET: a write to the test environment,
 * or a read request of the site model. A redirect that would repeat it (307, 308) is only followed
 * to an address `mayRepeat` allows; any other redirect only where `mayFollow` allows. Returns the
 * address of a request the browser will repeat.
 */
export async function passOn(route: Route, context: BrowserContext, mayRepeat: MayGo, mayFollow: MayGo = () => true): Promise<string | null> {
  return (await forward(route, context, mayRepeat, mayFollow)).repeated;
}

/** Whether a redirect may go on to an address: asked before the browser is sent there, or before it is fetched here. */
export type MayGo = (url: string) => boolean | Promise<boolean>;

/** How many steps of a redirect are followed here for what is no navigation, and how many pages that send a browser on come after each other. A browser gives up at about this many. */
const MAX_FOLLOWED_REDIRECTS = 5;
const MAX_ONWARD_PAGES = 20;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** How many requests go to one origin at the same time, from a context that opens no connection: a browser keeps about this many. */
const MAX_AT_ONCE = 6;

/**
 * Contexts of WebKit in a run with secrets. WebKit on macOS skips a proxy for a new connection to
 * `localhost` or `127.0.0.1`, and nothing sets that: only a browser that opens no connection at all
 * stays inside the boundary. So everything such a context asks for is fetched here, through the proxy
 * of the context, and the browser gets the answer (`proceed`). The page keeps its real address.
 */
const withoutConnections = new WeakSet<BrowserContext>();

/** Whether this context opens no connection of its own. */
export const opensNoConnection = (context: BrowserContext): boolean => withoutConnections.has(context);

const places = new WeakMap<BrowserContext, Map<string, { busy: number; waiting: (() => void)[] }>>();

/** Run work with at most `MAX_AT_ONCE` of its kind at one origin. */
async function inTurn(context: BrowserContext, origin: string, work: () => Promise<void>): Promise<void> {
  const origins = places.get(context) ?? new Map<string, { busy: number; waiting: (() => void)[] }>();
  places.set(context, origins);
  const place = origins.get(origin) ?? { busy: 0, waiting: [] };
  origins.set(origin, place);
  if (place.busy >= MAX_AT_ONCE) await new Promise<void>((resolve) => place.waiting.push(resolve));
  else place.busy++;
  try {
    await work();
  } finally {
    const next = place.waiting.shift();
    if (next) next();
    else place.busy--;
  }
}

/** Contexts of a trial, with the change that is made in what the site sends them. */
const trials = new WeakMap<BrowserContext, { change: Change; runDir: string }>();

/** The trial a request belongs to, when its change is about the answer to it. */
function trialOf(route: Route, context: BrowserContext): { change: Change; runDir: string } | null {
  const trial = trials.get(context);
  return trial && route.request().method() === "GET" && changeCovers(trial.change, route.request().url()) ? trial : null;
}

/** The text with the edits of the trial made in it. What became of each edit is written down. */
function editedText(trial: { change: Change; runDir: string }, url: string, text: string): string {
  const edited = applyChange(trial.change, url, text);
  recordAttempts(trial.runDir, edited.attempts);
  return edited.text;
}

/** An answer as the browser gets it: with the change of a trial made in its text, or as it came. */
async function giveAnswer(route: Route, response: APIResponse, context: BrowserContext): Promise<void> {
  const trial = trialOf(route, context);
  // A redirect or "not changed" has no text to change; an error page has, and a visitor sees it.
  if (trial === null || (response.status() >= 300 && response.status() < 400)) return route.fulfill({ response });
  const bytes = await response.body();
  const read = bytes.toString("utf8");
  // Text in another encoding would come back damaged, so no edit is made in it: its attempt says the text was not found.
  const isWhole = Buffer.from(read, "utf8").equals(bytes);
  const text = editedText(trial, route.request().url(), isWhole ? read : "");
  // An answer no edit was made in goes on as it came, byte for byte.
  if (!isWhole || text === read) return route.fulfill({ response });
  // The text here is unpacked and has another length; an answer kept under its old tag would come back unchanged.
  const { "content-encoding": _encoding, "content-length": _length, etag: _etag, "last-modified": _modified, ...headers } = response.headers();
  return route.fulfill({ status: response.status(), headers, body: Buffer.from(text, "utf8") });
}

/** Let a request go on: to the network, or in a context that opens no connection, through the proxy from here. The one way a request of a browser leaves, other than what a page holds already. */
export async function proceed(route: Route, context: BrowserContext, mayFollow: MayGo = () => true): Promise<void> {
  const url = route.request().url();
  const trial = trialOf(route, context);
  if (/^https?:/i.test(url) && asksWorkerScript(route.request())) {
    const edit = trial === null ? undefined : (script: string): string => editedText(trial, url, script);
    // The page went away while the script was on its way; there is nobody left to answer.
    return answerWorkerScript(route, mayFollow, RENDERING.navigationTimeoutMs, edit).catch(() => route.abort("failed").catch(() => undefined));
  }
  if (trial === null && (!withoutConnections.has(context) || !/^https?:/i.test(url))) return route.continue();
  const fetched = async (): Promise<void> => {
    try {
      const response = await route.fetch({ maxRedirects: 0, timeout: RENDERING.navigationTimeoutMs });
      await fulfillAnswer(route, response, context, mayFollow);
      await response.dispose();
    } catch {
      // The page went away while the answer was on its way; there is nobody left to answer.
      await route.abort("failed").catch(() => undefined);
    }
  };
  await (withoutConnections.has(context) ? inTurn(context, new URL(url).origin, fetched) : fetched());
}

/** How many pages that send the browser on came after each other, per context. */
const onwardPages = new WeakMap<BrowserContext, number>();

/** An answer WebKit cannot be given: it refuses every status from 300 to 399 from a route, and a request that gets no answer holds the page for good. */
const noAnswer = (route: Route, whyNl: string): Promise<void> => route.fulfill({ status: 502, contentType: "text/plain; charset=utf-8", body: `loep: ${whyNl}\n` });

/**
 * Give the browser the answer that was fetched for a route. WebKit refuses a redirect there
 * (`Cannot fulfill with redirect status`), and what Firefox follows from there passes no route, so
 * a step past the first would go unseen. So in both a navigation gets a page that sends it on, and goes
 * through the route again, and anything else gets the end of the redirect, fetched here. Chromium is
 * watched at each step by its protocol session. A write that
 * keeps its method is repeated here too, once.
 */
export async function fulfillAnswer(route: Route, response: APIResponse, context: BrowserContext, mayFollow: MayGo = () => true): Promise<void> {
  if (context.browser()?.browserType().name() === "chromium") return giveAnswer(route, response, context);
  const request = route.request();
  const status = response.status();
  if (status < 300 || status >= 400) {
    if (request.isNavigationRequest()) onwardPages.delete(context);
    return giveAnswer(route, response, context);
  }
  // The browser has no copy of what it asked for here: it asked because the route answers, so ask once more without the condition.
  if (status === 304) {
    const { "if-none-match": _match, "if-modified-since": _since, ...headers } = request.headers();
    return giveAnswer(route, await route.fetch({ headers, maxRedirects: 0, timeout: RENDERING.navigationTimeoutMs }), context);
  }
  const location = response.headers()["location"];
  if (location === undefined || !REDIRECTS.has(status)) return noAnswer(route, `de site antwoordde met ${status}, en dat kan de browser via de route niet krijgen`);
  const target = new URL(location, request.url());
  if (!/^https?:$/.test(target.protocol)) return noAnswer(route, "de site stuurde door naar een adres dat geen webadres is");
  target.hash ||= new URL(request.url()).hash;
  const safe = request.method() === "GET" || request.method() === "HEAD";
  const repeats = !safe && (status === 307 || status === 308);
  // Firefox repeats a request itself, and a route can do that for no one: that one step it takes as it comes.
  if (repeats && context.browser()?.browserType().name() === "firefox") return route.fulfill({ response });
  if (request.isNavigationRequest() && !repeats) {
    const pages = (onwardPages.get(context) ?? 0) + 1;
    onwardPages.set(context, pages);
    if (pages > MAX_ONWARD_PAGES) {
      onwardPages.delete(context);
      return noAnswer(route, "deze doorverwijzing houdt niet op");
    }
    return route.fulfill({ status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", [ONWARD_HEADER]: "1" }, body: onwardPage(target.href) });
  }
  let next = target.href;
  for (let hop = 0; hop < MAX_FOLLOWED_REDIRECTS; hop++) {
    if (!(await mayFollow(next))) return route.abort("blockedbyclient");
    const answer = await route.fetch({ url: next, maxRedirects: 0, timeout: RENDERING.navigationTimeoutMs, ...(repeats && hop === 0 ? {} : { method: request.method() === "HEAD" ? "HEAD" : "GET", postData: "" }) });
    const onward = answer.headers()["location"];
    if (!REDIRECTS.has(answer.status()) || onward === undefined) return answer.status() >= 300 && answer.status() < 400 ? noAnswer(route, `de site antwoordde met ${answer.status()}, en dat kan WebKit via de route niet krijgen`) : route.fulfill({ response: answer });
    // A second repeat of a write is one nobody counted.
    if (repeats && (answer.status() === 307 || answer.status() === 308)) return noAnswer(route, "deze verzending zou een tweede keer worden herhaald");
    next = new URL(onward, next).href;
    await answer.dispose();
  }
  return noAnswer(route, "deze doorverwijzing houdt niet op");
}

/** `passOn`, with the answer the browser was given: null when it was refused or nobody was left to answer. */
async function forward(route: Route, context: BrowserContext, mayRepeat: MayGo, mayFollow: MayGo = () => true): Promise<{ repeated: string | null; response: APIResponse | null }> {
  const request = route.request();
  const refuse = (): Promise<void> => (request.isNavigationRequest() ? route.fulfill(REFUSED_ANSWER) : route.abort("blockedbyclient"));
  try {
    const response = await route.fetch({ maxRedirects: 0 });
    const location = response.headers()["location"];
    let repeated: string | null = null;
    if (response.status() >= 300 && response.status() < 400 && location) {
      const target = new URL(location, request.url()).href;
      const keepsMethod = response.status() === 307 || response.status() === 308;
      if (!(await (keepsMethod ? mayRepeat(target) : mayFollow(target)))) {
        await refuse();
        return { repeated: null, response: null };
      }
      if (keepsMethod) repeated = target;
    }
    await fulfillAnswer(route, response, context, mayFollow);
    return { repeated, response };
  } catch {
    // The page went away while the answer was on its way; there is nobody left to answer.
    await route.abort("failed").catch(() => undefined);
    return { repeated: null, response: null };
  }
}

/**
 * The navigations the run answered with "no content" instead of sending them: that answer looks like one of the
 * server and is none. A probe asks per request (`wasRefused`), so a real 204 next to a refusal stays an answer.
 */
const refusedNavigations = new WeakSet<Request>();

/** Note a navigation that the run is about to answer with "no content" instead of sending it. */
export const markRefused = (request: Request): void => {
  if (request.isNavigationRequest()) refusedNavigations.add(request);
};

/** Whether the run answered this request itself with "no content" because it refused it. */
export const wasRefused = (request: Request): boolean => refusedNavigations.has(request);

export type WriteOutcome =
  | { kind: "sent"; entry: PassedWrite; repeated: PassedWrite | null }
  | { kind: "replayed"; replay: PassedReplay; noteNl: string }
  | { kind: "refused"; budget: "out" | "share" | "spacing"; reasonNl: string };

/**
 * A write to the test environment: answered from a recording when the same request was sent before
 * (see `httpRecordings`), and otherwise taken from the budget and sent, or refused when the budget says
 * no. The answer to a request with a test value in its body is recorded. Where the server sends the
 * browser next has to be allowed by `mayFollow`; a redirect that repeats the request (307, 308) only goes
 * to the test environment, and that repeat is noted, not counted again. `sender`: the session whose page it is.
 * `until`: a write held back only for the spacing waits for its turn until then (see `claimInTurn`); absent, it does not wait.
 * `onRefused`: called for a refused write before the browser gets its answer, so a probe that reads a count then sees it.
 */
export async function sendOrReplay(context: BrowserContext, route: Route, writes: WriteAccess, options: { sender?: string | undefined; mayFollow?: (url: string) => boolean; until?: SendDeadline; onRefused?: () => void } = {}): Promise<WriteOutcome> {
  const request = route.request();
  const method = request.method();
  const url = request.url();
  const recordings = httpRecordings(writes.runDir, writes.source);
  const shield = shieldOf(writes.runDir, url);
  const body = bodyBufferOf(request);
  const send = httpSendOf(body, request.headers()["content-type"], MESSAGE_VALUES);
  const recording = send ? recordings.find(method, url, send) : null;
  if (recording) {
    // Answered here: nothing goes to the server, and no cookie of the recording is set.
    await route.fulfill({ status: recording.answer.status, headers: recording.answer.headers, body: Buffer.from(recording.answer.base64, "base64") }).catch(() => undefined);
    const replay = recordings.replayed(url, recording, options.sender);
    return { kind: "replayed", replay, noteNl: httpReplayNl(recording, replay.matchedOn) };
  }
  const claim = await claimInTurn(writes, method, url, { sender: options.sender }, options.until ?? null);
  if (!claim.ok) {
    options.onRefused?.();
    markRefused(request);
    await (request.isNavigationRequest() ? route.fulfill({ status: 204, body: "" }) : route.abort("blockedbyclient")).catch(() => undefined);
    return { kind: "refused", budget: claim.budget, reasonNl: claim.reasonNl };
  }
  // What the browser asks for after a redirect does not pass the route: where it lands is watched from before it gets the answer.
  const landing = send ? watchLanding(context, request) : null;
  const at = Date.now();
  const { repeated, response } = await forward(route, context, (target) => isWriteOrigin(writes, target), options.mayFollow);
  const repeatedEntry = repeated ? writes.record(method, repeated, { repeat: true, sender: options.sender }) : null;
  if (send && response && landing) void recordAnswer(recordings, { method, url, send, response, landing, origin: new URL(url).origin, sender: options.sender, at, shield }).catch(() => landing.cancel());
  else landing?.cancel();
  return { kind: "sent", entry: claim.entry, repeated: repeatedEntry };
}

/**
 * Whether a redirect in the sweep may go on to an address: where `allowed` says so and, off the hosts of the site, only
 * when the next step carries no secret of the run with the headers, and a repeat with the body, of this request.
 */
const keepsSecrets = (context: BrowserContext, scope: { hosts: string[]; siteHosts?: string[]; runDir?: string | undefined }, request: Request, allowed: MayGo = () => true): MayGo => async (target) =>
  (await allowed(target)) && (onSite(scope, target) || (await secretLeavesRunNl(context, scope, request, target)) === null);

/** In the sweep, a request to a host outside the run that carries a secret of the run, or an authorization header, does not go (see `secretLeavesRunNl`): whether it was refused. */
async function refuseLeaving(route: Route, context: BrowserContext, scope: { hosts: string[]; runDir?: string | undefined }): Promise<boolean> {
  if (!(await secretLeavesRunNl(context, scope, route.request()))) return false;
  markRefused(route.request());
  await (route.request().isNavigationRequest() ? route.fulfill({ status: 204, body: "" }) : route.abort("blockedbyclient")).catch(() => undefined);
  return true;
}

/** A GET or HEAD of the sweep in a run with secrets: a guarded address takes from the budget like any write. */
async function openShielded(route: Route, context: BrowserContext, shield: Shield, writes: WriteAccess, spaced: NavigationSpacing | null, mayFollow: MayGo): Promise<void> {
  const link = route.request().isNavigationRequest() ? shield.guardedId(route.request().url()) : null;
  if (link && claimLink(writes, route.request().url(), link, undefined)) return void (await route.fulfill({ status: 204, body: "" }).catch(() => undefined));
  if (spaced && loadsTab(route)) await spaced.before(route.request().url());
  await proceed(route, context, mayFollow).catch(() => undefined);
}

/** The body of a request as bytes, or null when it has none. */
function bodyBufferOf(request: Request): Buffer | null {
  try {
    return request.postDataBuffer();
  } catch {
    return null;
  }
}

/** How long the browser may take after a redirect to land on a page, for the answer to be recorded. */
const LANDING_MS = 15_000;

interface Landing {
  /** The requests the browser made after the answer, the last one for the page it landed on. */
  hops: Request[];
  response: Response;
  /** Its body, asked for as soon as it arrived: a page that is closed right after cannot be read any more. */
  body: Promise<Buffer | null>;
}

type LandingWatch = { landed: Promise<Landing | null>; cancel: () => void };

/** Wait for the page the browser lands on after the answer to `sent`: the first answer that is no redirect in the chain that began with it. Null when it does not land in time, or the context closes. */
function watchLanding(context: BrowserContext, sent: Request): LandingWatch {
  let resolve: (landing: Landing | null) => void = () => undefined;
  const landed = new Promise<Landing | null>((done) => (resolve = done));
  const onResponse = (response: Response): void => {
    const hops: Request[] = [];
    let at: Request | null = response.request();
    while (at && at !== sent) {
      hops.unshift(at);
      at = at.redirectedFrom();
    }
    if (at !== sent || hops.length === 0 || (response.status() >= 300 && response.status() < 400)) return;
    // empty: landingRefusalNl then says that the page was not to be read
    finish({ hops, response, body: response.body().catch(() => null) });
  };
  const onClose = (): void => finish(null);
  const timer = setTimeout(() => finish(null), LANDING_MS);
  timer.unref?.();
  function finish(landing: Landing | null): void {
    clearTimeout(timer);
    context.off("response", onResponse);
    context.off("close", onClose);
    resolve(landing);
  }
  context.on("response", onResponse);
  context.on("close", onClose);
  return { landed, cancel: () => finish(null) };
}

/**
 * Keep the answer to a request that was sent for real, with why it may not be played when that is so. After
 * a redirect the page the browser landed on is asked for once more, without any cookie: a page that then
 * looks different depends on the session (a message kept for the next page, a token per visit), and a replay,
 * which sets no cookie, would show another page. Such a recording is never played. A browser that did not
 * land in time leaves no recording: the next send is real.
 */
async function recordAnswer(recordings: HttpRecordings, sent: { method: string; url: string; send: { key: string; bodySha256: string }; response: APIResponse; landing: LandingWatch; origin: string; sender: string | undefined; at: number; shield: Shield | null }): Promise<void> {
  const { response, landing } = sent;
  const headers = response.headers();
  const body = await response.body();
  let refusedNl = answerRefusalNl({ status: response.status(), headers, body }, sent.url, sent.origin);
  let chain: { url: string; status: number }[] | undefined;
  if (response.status() >= 300 && response.status() < 400 && !refusedNl) {
    const landed = await landing.landed;
    if (!landed) return;
    // empty: a hop without an answer gets status 0, which is no page to play back
    chain = await Promise.all(landed.hops.map(async (hop) => ({ url: hop.url(), status: hop === landed.response.request() ? landed.response.status() : ((await hop.response().catch(() => null))?.status() ?? 0) })));
    refusedNl = await landingRefusalNl(landed, chain, sent.origin, sent.shield);
  } else landing.cancel();
  recordings.record({ method: sent.method, url: sent.url, send: sent.send, answer: { status: response.status(), headers: keptHeaders(headers), base64: body.toString("base64") }, ...(chain ? { chain } : {}), refusedNl, sender: sent.sender, at: sent.at });
}

/** Why the page after a redirect makes the recording unplayable, in Dutch, or null when it does not. */
async function landingRefusalNl(landed: Landing, chain: { url: string; status: number }[], origin: string, shield: Shield | null): Promise<string | null> {
  if (chain.some((hop) => new URL(hop.url).origin !== origin)) return "de doorverwijzing leidde buiten de testomgeving";
  const final = chain.at(-1)!;
  if (final.status < 200 || final.status >= 300) return `de pagina na de doorverwijzing antwoordde met ${final.status}`;
  const seen = await landed.body;
  if (!seen) return "de pagina na de doorverwijzing was niet te lezen";
  // Asking once more would use up a link that works once, and nobody would know.
  if (shield?.touchesGuarded(final.url)) return "de doorverwijzing leidt naar een persoonlijke link, en die wordt niet nog een keer gevraagd";
  try {
    // Once more, without any cookie: the page a replay leads to has to be the same without the session.
    const fresh = await shieldedFetch(shield, final.url, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
    const freshBody = Buffer.from(await fresh.arrayBuffer());
    if (fresh.status !== final.status || !freshBody.equals(seen)) return "de pagina na de doorverwijzing ziet er zonder de cookies van de browser anders uit: ze hangt af van de sessie, of van een kenmerk dat per keer verandert";
  } catch {
    return "niet na te gaan of de pagina na de doorverwijzing een sessie nodig heeft";
  }
  return null;
}

/** The body of a request as text, or null when it has none or it cannot be read as text. */
export function bodyOf(request: { postData(): string | null }): string | null {
  try {
    return request.postData();
  } catch {
    return null;
  }
}

/**
 * The browser of every measurement. Without partial raster: Chromium otherwise redraws only the part of
 * a tile that changed, and now and then a pixel or two on a smoothed edge then differs slightly from the
 * same page drawn whole. Where loep compares pictures exactly, such as the thumb of a slider before it is
 * hidden and after it is back, a page that stands still would then seem to move.
 */
export async function launchBrowser(): Promise<Browser> {
  return chromium.launch({ args: ["--font-render-hinting=none", "--disable-lcd-text", "--disable-partial-raster"] });
}

/**
 * Stops the page from sending anything over a WebSocket while it is active. Requests
 * other than GET are always refused; a socket has to stay open for the page to work,
 * so it is only silenced around actions that could submit something.
 */
export interface WriteGuard {
  active: boolean;
  blocked: number;
  /** Socket messages of the page that went to the server, also on a socket opened before a probe watched. Absent until the first. */
  sent?: number;
  /**
   * Navigations that could change something (no GET or HEAD) that the context refused, whatever the reason: past the budget,
   * to an origin where the run may not send, to a site that refused the run. They are answered with "no content", so the
   * browser sees no failed request and the page stays. Absent until the first.
   */
  refusedNavigations?: number;
}

/** Count a navigation that could change something and that the context refused: it is answered, so no probe sees it fail. */
const countRefusal = (guard: WriteGuard | undefined, request: Request): void => {
  if (!request.isNavigationRequest() || request.method() === "GET" || request.method() === "HEAD") return;
  markRefused(request);
  if (!guard) return;
  guard.refusedNavigations = (guard.refusedNavigations ?? 0) + 1;
};

/** What a guard refused so far: socket messages and navigations that could change something. A probe tells a refused write by its growth. */
export const refusedSoFar = (guard: WriteGuard): number => guard.blocked + (guard.refusedNavigations ?? 0);

/** Count a socket message that went to the server. */
const sentBy = (guard: WriteGuard | undefined): void => {
  if (guard) guard.sent = (guard.sent ?? 0) + 1;
};

/** Whether the contexts of this browser are given permission to fill the clipboard. */
export const hasClipboardPermission = (browser: Browser): boolean => browser.browserType().name() === "chromium";

/**
 * The sentence that a failure to copy may come from the test browser, or null when there is
 * no reason to say so. What the page wrote to the clipboard decides: a write the browser took
 * shows that the test browser was not in the way, and a write the browser refused always gets
 * the sentence. Without any write the words of the page are all there is: a message that
 * copying or the clipboard failed. Reading the clipboard is refused in every test browser,
 * filling it is allowed only where the browser has a permission for it, and a page without
 * https has no clipboard at all.
 */
export function clipboardNote(texts: string[], canWrite: boolean, writes: ClipboardWrite[] = []): string | null {
  if (writes.some((write) => write.ok === true)) return null;
  const about = /klembord|clipboard|kopi[eë]|\bcop(?:y|ied)\b|plak|\bpaste/i;
  const failed = /mislukt|niet gelukt|ging mis|niet mogelijk|kon niet|kan niet|geweigerd|fout|failed|unable|could not|cannot|denied|error/i;
  if (!writes.some(refusedByBrowser) && !texts.some((text) => about.test(text) && failed.test(text))) return null;
  return `de melding over kopiëren of het klembord kan aan de testbrowser liggen: ${canWrite ? "die mag het klembord vullen maar niet lezen, en op een pagina zonder https bestaat het klembord niet" : "deze browser kent geen toestemming voor het klembord"}. Schrijf dit er letterlijk bij en meld de mislukking niet als gebrek van de site`;
}

/** Something that spaces navigations to the same host: `Politeness` of the session process. */
export interface NavigationSpacing {
  before(url: string): Promise<void>;
  /** A 429 made the run go slower: space at least this much from now on (#749). */
  slowTo?(delayMs: number): void;
}

let spacing: NavigationSpacing | null = null;
let stopWatchingPace: (() => void) | null = null;

/**
 * Space every navigation of a top frame in every browser context of this process from here on, or
 * stop doing so with null. The sweep sets this while it measures pages at the same time: the site then
 * gets no more navigations per second than the sessions of the agents may give it. A 429 during the
 * sweep makes the spacing go slower for the rest of the run, also when the sweep had no spacing yet (#749).
 */
export function spaceNavigations(next: NavigationSpacing | null): void {
  spacing = next;
  stopWatchingPace?.();
  stopWatchingPace = next?.slowTo ? (runBlockade()?.blockade.watchPace({ slowTo: (delayMs) => next.slowTo!(delayMs) }) ?? null) : null;
}

/** Whether a request loads the document of a tab, not of a frame inside it. */
const loadsTab = (route: Route): boolean => {
  try {
    return route.request().isNavigationRequest() && route.request().frame().parentFrame() === null;
  } catch {
    // A request without a frame, such as one of a worker: no navigation.
    return false;
  }
};

/** Per browser context: the hosts that answered through Cloudflare, so that only there a path of Cloudflare's own check passes. */
const cloudflareHosts = new WeakMap<BrowserContext, Set<string>>();

/** Whether a host answered through Cloudflare in this context. */
export const answeredByCloudflare = (context: BrowserContext, host: string): boolean => cloudflareHosts.get(context)?.has(host) ?? false;

/** Per context: how many holds are on (see `withWritesHeld`), and how many requests and socket frames they held back. */
const heldWrites = new WeakMap<BrowserContext, { holds: number; held: number }>();

/**
 * Hold back every request that is no GET or HEAD, and every socket frame the page sends, in a whole context while
 * `work` runs, whatever the run may send: for a step that never needs to write, such as closing a dialog. A held
 * navigation is answered with "no content", so the page stays; any other request is aborted. `held` counts what was
 * held back since the hold began. The route is registered last, so it goes before every other route of the context.
 * With `playerReads` a fixed read rule of loep holds here too: YouTube's player asks for its film with a POST, so without
 * it no film starts. Such a request goes on to the filter of the run, which decides as it does outside a hold.
 */
export async function withWritesHeld<T>(context: BrowserContext, work: (held: () => number, refused: () => string[]) => Promise<T>, options: { playerReads?: boolean } = {}): Promise<T> {
  const hold = await startHold(context, options.playerReads === true);
  try {
    return await work(hold.held, hold.refused);
  } finally {
    await hold.release();
  }
}

/** The origin of the login of the run this process works for, when it is `runDir`: the manifest has it only once a person logged in through loep. */
const runLoginMarkOf = (runDir: string): string | null => (runOfLogin() === runDir ? (runLoginMark()?.origin ?? null) : null);

/** Per context: the test environment of the run, for the read rules of loep there (see `environmentReadFor`). */
const testEnvironments = new WeakMap<BrowserContext, TestEnvironment>();

/** Give a context the test environment of the run; a session sets it from its scope, which knows the origins also when this process has no `runWrites`. */
export function setTestEnvironment(context: BrowserContext, environment: TestEnvironment | null): void {
  if (environment && environment.origins.length > 0) testEnvironments.set(context, environment);
  else testEnvironments.delete(context);
}

/** The test environment a context reads with, or null: for the dry run of the login, which says whether the check of the login has it. */
export const testEnvironmentOf = (context: BrowserContext): TestEnvironment | null => testEnvironments.get(context) ?? null;

/** The read rule of loep for the test environment of this context that covers a request, or null; never for a navigation. */
export function environmentReadOf(context: BrowserContext, request: Request): EnvironmentRead | null {
  if (request.isNavigationRequest()) return null;
  return environmentReadFor({ method: request.method(), url: request.url(), headers: request.headers(), bodyBytes: bodyBufferOf(request)?.length ?? null }, testEnvironments.get(context));
}

/** Whether a request may go on after a read of the test environment: repeated only under the same rule, followed only on the test environment. */
export function environmentFollow(context: BrowserContext, request: Request, rule: EnvironmentRead): { mayRepeat: MayGo; mayFollow: MayGo } {
  const environment = testEnvironments.get(context);
  const same = { method: request.method(), headers: request.headers(), bodyBytes: bodyBufferOf(request)?.length ?? null };
  return {
    mayRepeat: (target) => environmentReadFor({ ...same, url: target }, environment)?.id === rule.id,
    mayFollow: (target) => inTestEnvironment(target, environment?.origins ?? []),
  };
}

/** Per context the hosts of the site itself, for a fixed read rule that holds only there. Without them such a rule covers nothing. */
const readSites = new WeakMap<BrowserContext, { siteHosts?: string[] }>();

/** Say for a context which hosts are the site itself: the sweep when it makes the context, a session with its own scope. */
export const setReadSite = (context: BrowserContext, scope: { siteHosts?: string[] }): void => void readSites.set(context, scope);

/** The fixed read rule of loep that covers a request of this context, by its address or, on the site itself, by its whole body too; never for a navigation. With `url` the same request at another address, as after a redirect. */
export function fixedReadOf(context: BrowserContext, request: Request, url: string = request.url()): FixedRead | null {
  if (request.isNavigationRequest()) return null;
  const site = readSites.get(context);
  return fixedReadFor(request.method(), url, request.headers()) ?? (site ? siteReadFor({ method: request.method(), url, headers: request.headers(), body: bodyOf(request) }, (target) => onSite(site, target)) : null);
}

/** Start a hold as `withWritesHeld` does; it lasts until `release`. Holds nest: writes pass again when the last one ends. */
async function startHold(context: BrowserContext, playerReads = false): Promise<{ held: () => number; refused: () => string[]; release: () => Promise<void> }> {
  const state = heldWrites.get(context) ?? { holds: 0, held: 0 };
  heldWrites.set(context, state);
  const start = state.held;
  const refused = new Set<string>();
  const route = (entry: Route): Promise<void> => {
    const request = entry.request();
    if (["GET", "HEAD", "OPTIONS"].includes(request.method())) return entry.fallback();
    if (playerReads && fixedReadOf(context, request) !== null) return entry.fallback();
    state.held++;
    refused.add(`${request.method()} ${request.url().split(/[?#]/)[0]!}`);
    markRefused(request);
    return request.isNavigationRequest() ? entry.fulfill({ status: 204, body: "" }) : entry.abort("blockedbyclient");
  };
  state.holds++;
  await context.route("**/*", route);
  let released = false;
  return {
    held: () => state.held - start,
    refused: () => [...refused],
    release: async () => {
      if (released) return;
      released = true;
      state.holds--;
      await context.unroute("**/*", route).catch(() => undefined);
    },
  };
}

/**
 * Hold back every write of the context of a page until that page is closed: for the last step on a page, after
 * which a timer of the page can still send (a request half a second after Escape). The page closes with its timers.
 */
export async function holdWritesUntilClosed(page: Page): Promise<void> {
  const hold = await startHold(page.context());
  if (page.isClosed()) return hold.release();
  page.once("close", () => void hold.release());
}

export async function newContext(browser: Browser, options: ContextOptions = {}, guard?: WriteGuard): Promise<BrowserContext> {
  // A run with a login starts every context with the session a person left behind; any other run starts clean, as it did.
  const login = options.storageState ?? runLoginState();
  const runDir = options.runDir ?? (options.writes ?? runWrites())?.runDir ?? runOfLogin() ?? undefined;
  if (runDir !== undefined) registerSessionSecrets(runDir);
  // Also a context that may not send has a boundary: what it gets from the site can hold the real values all the same.
  const boundary = await boundaryForContext(browser, runDir);
  const context = await browser.newContext({
    ...boundary,
    ...(login ? { storageState: boundary.proxy ? sessionWithAliases(runDir!, login) : login } : {}),
    // The sites under test send a strict CSP; without this the engines cannot be injected.
    bypassCSP: true,
    viewport: options.viewport ?? RENDERING.viewport,
    deviceScaleFactor: options.deviceScaleFactor ?? RENDERING.deviceScaleFactor,
    locale: RENDERING.locale,
    timezoneId: RENDERING.timezoneId,
    reducedMotion: options.reducedMotion ?? RENDERING.reducedMotion,
    colorScheme: options.colorScheme ?? "light",
    serviceWorkers: "block",
  });
  if (boundary.proxy && browser.browserType().name() === "webkit") withoutConnections.add(context);
  const trialRun = runDir ?? runScope()?.runDir;
  const change = changeOfRun(trialRun);
  if (change) {
    trials.set(context, { change, runDir: trialRun! });
    // Chromium does not count an answer given here as one from the local network, and then keeps the page from the parts another local address serves.
    if (browser.browserType().name() === "chromium" && change.edits.some((edit) => isPrivateHost(new URL(edit.url).hostname))) await context.grantPermissions(["local-network-access"]);
  }
  if (trialRun !== undefined) recordReceived(context, trialRun);
  if (boundary.proxy) await markInsideBoundary(context, runDir!, boundary.proxy);
  context.setDefaultNavigationTimeout(RENDERING.navigationTimeoutMs);
  await watchWorkers(context);
  await installBans(context, trialRun);
  // Settling counts the requests of a page, also those from before it was asked to settle.
  context.on("page", trackRequests);
  context.on("requestfinished", pictureDone);
  context.on("requestfailed", pictureDone);
  const viaCloudflare = new Set<string>();
  cloudflareHosts.set(context, viaCloudflare);
  // The blockade of the run, in a command of the sweep: a site that refused the evaluation is asked nothing, and a 429 it gives ends the asking.
  const blockade = options.withoutBlockade ? null : runBlockade();
  context.on("response", (response) => {
    if (blockade && blockade.ofSite(response.url())) {
      const status = response.status();
      const navigation = response.request().isNavigationRequest() && response.request().method() === "GET";
      if (status === 429) blockade.blockade.tooMany(response.url(), response.headers()["retry-after"], response.request().isNavigationRequest());
      // A firewall that refuses navigations with 401 or 403 after the site served pages refuses the run; the error page is no page of the site.
      else if (REFUSAL_STATUSES.has(status) && navigation) blockade.blockade.refusedNavigation(response.url(), status, response.headers(), async () => (await response.body()).length);
      // A page that serves counts as served here too, so two forbidden addresses far apart in a sweep are no firewall.
      if (navigation && status >= 200 && status < 400 && status !== 204) blockade.blockade.loaded(response.url());
    }
    try {
      if (servedByCloudflare(response.headers())) viaCloudflare.add(new URL(response.url()).hostname);
    } catch {
      // A response without an address with a host, such as one for data: or blob:.
    }
  });
  // A navigation that got no answer at all: several in a row are the site that is down or refuses this machine, not pages that fail (#978).
  context.on("requestfailed", (request) => {
    const error = request.failure()?.errorText ?? "";
    if (blockade && request.isNavigationRequest() && NO_ANSWER.test(error) && blockade.ofSite(request.url())) blockade.blockade.failed(request.url(), { distinct: true, error });
  });
  // A copy button writes to the clipboard. A browser that was not given permission refuses, and the page then reports a
  // failure no visitor gets. Only Chromium knows this permission (in WebKit and Firefox asking for it is an error), and
  // only writing is allowed: what is on a clipboard is no business of a page under test.
  if (hasClipboardPermission(browser)) await context.grantPermissions(["clipboard-write"]);
  const writes = options.writes === undefined ? runWrites() : options.writes;
  // A read of the test environment is no write: a context that may send nothing (writes: null), such as the one that checks
  // whether the login still holds, still reads as the app does, or the renewal of a short session would look like a logout.
  // A recheck has no permission at all, and reads on the environments the evaluation declared (#988).
  const environment = (writes ?? runWrites())?.origins ?? (runDir !== undefined ? testEnvironmentsForRun(runDir).flat() : []);
  setTestEnvironment(context, { origins: environment, loggedIn: login !== undefined });
  const reads = options.reads ?? runReads();
  // In a command of the sweep, the scope of the run as a session has it: a secret of the run stays off a host outside it, as in a session.
  // A context with the login of a run outside the sweep (the inventory, the check of the login) keeps it off every host but the site too.
  const scope = runScope() ?? (login !== undefined && runDir !== undefined ? loginScopeOf(runDir, loginForRun(runDir)?.origin ?? runLoginMarkOf(runDir)) : null);
  // A fixed read without a scope (a run without a login): the hosts of the site are still the site, its own request does not leave. Read once, as the context opens.
  const fixedHosts = scope === null ? siteHostsOfRun(runDir) : [];
  const fixedScope = scope ?? { hosts: fixedHosts, siteHosts: fixedHosts, runDir };
  setReadSite(context, fixedScope);
  // An evaluation must never change the site under test: only safe requests pass. The
  // exceptions are the origin of a test environment that the run was given at inventory, and
  // the read requests of a checked site model: a question to a search service, by method, origin and path.
  // A redirect off the hosts of the site is asked again whether a secret of the run goes with it, as the read itself was.
  const openRead = (route: Route): Promise<void> => {
    const spaced = spacing;
    const follow = scope ? keepsSecrets(context, scope, route.request()) : undefined;
    const shield = shieldOf(writes?.runDir, route.request().url());
    if (shield) return openShielded(route, context, shield, writes!, spaced, follow ?? (() => true));
    if (spaced && loadsTab(route)) return spaced.before(route.request().url()).then(() => proceed(route, context, follow).catch(() => undefined));
    return proceed(route, context, follow);
  };
  // A redirect that Chromium follows past the route is asked on a protocol session whether its next step carries a secret of the run off the site (#891).
  if (boundary.proxy) guardSecretRedirects(context, fixedScope);
  await context.route("**/*", timelineBound(async (route: Route) => {
    await secretRedirectsWatched(route.request());
    const method = route.request().method();
    const refuse = (): Promise<void> => {
      // Also a GET: its "no content" is no answer of the site (see `wasRefused`).
      markRefused(route.request());
      countRefusal(guard, route.request());
      return route.request().isNavigationRequest() ? route.fulfill({ status: 204, body: "" }) : route.abort("blockedbyclient");
    };
    if (socketWantedBy(route.request().url()) !== null) return refuse();
    // Logging out ends the session for everything that comes after: such a request never leaves, whatever its method.
    const personal = writes?.runDir !== undefined && shieldForRun(writes.runDir)?.touchesGuarded(route.request().url());
    if (logsOut(route.request().url()) && !personal) return refuse();
    // Nor does one to an origin that refused the evaluation. A short pause the site asked for is waited out, as before a navigation:
    // a page that was loading when another page got the 429 would otherwise lose its stylesheet or script. What is still refused, the page notes as not arrived.
    const url = route.request().url();
    let refusedBy = blockade?.blockade.refuses(url) ? await blockade.blockade.pause(url, PAUSE_IN_PAGE_SECONDS) : null;
    // A picture waits for its turn, and a 429 can come in while it does. After that pause it waits again, or all of them would go at once.
    if (!refusedBy) await pictureTurn(route.request(), blockade?.blockade);
    while (!refusedBy && blockade?.blockade.refuses(url)) {
      refusedBy = await blockade.blockade.pause(url, PAUSE_IN_PAGE_SECONDS);
      if (!refusedBy) await pictureTurn(route.request(), blockade.blockade);
    }
    if (refusedBy) {
      noteRefusedByBlockade(route.request(), refusedBy);
      return refuse().catch(() => undefined);
    }
    if (method === "GET" || method === "HEAD") {
      // A part of the site the run leaves out (inventory --exclude-path): the sweep opens no page there, as a session does not.
      if (scope && route.request().isNavigationRequest() && excludedPageNl(scope, route.request().url()) !== null) return refuse();
      // An address in a local network is no part of a site on the internet, and does not open here either (see `readsOutside`).
      if (scope && privateFromPublicSite(route.request().url(), (scope.siteHosts ?? scope.hosts).map((host) => `https://${host}`))) return refuse();
      // A window of another party is in the scope, but is that other party: only a read of the site itself goes without asking whether it carries a secret of the run.
      if (scope && !onSite(scope, route.request().url())) return refuseLeaving(route, context, scope).then((refused) => (refused ? undefined : openRead(route)));
      return openRead(route);
    }
    // Cloudflare's check whether the browser is a robot is answered by Cloudflare and never reaches the site.
    // What passes is noted for the report, as a fixed read is: it takes nothing from the budget, but it is no request that goes uncounted (#914).
    if (isChallenge(route.request().url(), (host) => viaCloudflare.has(host), { method, navigation: route.request().isNavigationRequest() })) {
      noteFixedRead({ method, address: addressOf(route.request().url()), rule: CHALLENGE_RULE });
      return proceed(route, context).catch(() => undefined);
    }
    // A read of the test environment of the run, such as a Connect call of an app that only gets data, or the renewal of the login: it takes nothing from the budget for sending.
    // The rules hold only on an origin the person who declared the test environment named, so a secret of the run may go there; a redirect stays on those origins.
    const environment = environmentReadOf(context, route.request());
    if (environment) {
      noteFixedRead({ method, address: addressOf(route.request().url()), rule: environment.id });
      const { mayRepeat, mayFollow } = environmentFollow(context, route.request(), environment);
      return passOn(route, context, mayRepeat, mayFollow).then(() => undefined);
    }
    // A fixed read rule of loep, as in a session without --strict: an embedded player fetching what it shows. It takes nothing from the budget for sending.
    const fixed = fixedReadOf(context, route.request());
    // What passed is noted for the report, which names every fixed rule that let something through.
    if (fixed) {
      const other = fixedReadRefusalNl(fixed, { method, url, body: bodyOf(route.request()) }, login !== undefined || (runDir !== undefined && runHasSecrets(runDir)));
      if (other) {
        noteRefusedRead({ method, address: addressOf(url), rule: fixed.id, reasonNl: other });
        return refuse();
      }
      const onTheSite = onSite(fixedScope, route.request().url());
      return (onTheSite ? Promise.resolve(false) : refuseLeaving(route, context, fixedScope)).then((refused) => {
        if (refused) return undefined;
        noteFixedRead({ method, address: addressOf(route.request().url()), rule: fixed.id });
        // A repeat or a step on is asked again, as the read itself was: it carries the headers, and a repeat the body, of the read.
        return passOn(route, context, keepsSecrets(context, fixedScope, route.request(), (target) => fixedReadOf(context, route.request(), target)?.id === fixed.id), keepsSecrets(context, fixedScope, route.request())).then(() => undefined);
      });
    }
    // A read request passes only when a rule covers it and its body is a question to the service of that rule; a covered request with another body is noted.
    const read = readDecision(reads, method, route.request().url(), route.request().headers(), bodyOf(route.request()));
    // A search service off the site gets no secret of the run either.
    if (read?.pass && scope && !onSite(scope, route.request().url()) && (await refuseLeaving(route, context, scope))) return undefined;
    if (read?.pass) return passOn(route, context, (target) => readRuleFor(reads, method, target)?.service === read.rule.service).then(() => undefined);
    if (read) noteRefusedRead({ method, address: addressOf(route.request().url()), rule: read.rule.id, reasonNl: read.reasonNl });
    // An aborted navigation replaces the page with an error page. "No content" leaves the page as it was.
    if (!isWriteOrigin(writes, route.request().url())) return refuse();
    // The sweep shares the budget for sending with the sessions: a write past it, or too soon after the previous one, is held back. The same request as one sent before is answered from its recording.
    return sendOrReplay(context, route, writes!, { onRefused: () => countRefusal(guard, route.request()) }).then(() => undefined);
  }));
  if (guard || writes) {
    await context.routeWebSocket(/.*/, (socket) => {
      // A socket opens a connection of its own, and on this machine WebKit does that past the proxy.
      if (withoutConnections.has(context) && isThisMachine(new URL(socket.url()).hostname)) return void socket.close();
      // A probe that acts on a field holds the context: a socket opened then never connects (see hold.ts).
      if (holdsConnection(context)) return void socket.close();
      const server = socket.connectToServer();
      // The socket of Cloudflare's check passes what the page says, as its other requests pass: Cloudflare answers it and the site never gets it.
      const challenge = isChallenge(socket.url(), (host) => viaCloudflare.has(host));
      if (challenge) noteFixedRead({ method: "WEBSOCKET", address: addressOf(socket.url()), rule: CHALLENGE_RULE });
      const free = !challenge && isWriteOrigin(writes, socket.url());
      const frames = new SocketFrames(MESSAGE_VALUES);
      // The answer to a real message is recorded, and a message that was sent before is played from its recording, as in a session.
      const recordings = free ? socketRecordings(writes!.runDir, writes!.source, MESSAGE_VALUES) : null;
      let recorder: Recorder | null = null;
      // A page that is closed hears nothing more: what the server says after that is no part of the answer the page got.
      context.once("close", () => recorder?.end());
      if (free) {
        server.onMessage((reply) => {
          socket.send(reply);
          recorder?.frame(reply);
        });
        // A handler for closing takes over passing it on: the server is closed as the page closed its side.
        socket.onClose((code, reason) => {
          recorder?.end();
          void server.close({ code, reason }).catch(() => undefined);
        });
      }
      socket.onMessage((message) => {
        // A probe that acts on a field holds back every frame, also to a write origin (see hold.ts).
        if (holdsFrame(context)) return void (guard && guard.blocked++);
        // While a hold is on (`withWritesHeld`) no frame leaves, whatever the run may send.
        const hold = heldWrites.get(context);
        if (hold && hold.holds > 0) {
          hold.held++;
          if (guard) guard.blocked++;
          return;
        }
        if (challenge) return void server.send(message);
        if (free) {
          // A frame takes one from the budget of the run, and past it, or too soon, it is held back; only a heartbeat or a message of the protocol is just noted.
          // The sweep acts on the page all the time, so no frame counts as sent by the page by itself.
          if (frames.counts(message)) {
            const recording = recordings!.find(socket.url(), message);
            if (recording) {
              recordings!.replayed(socket.url(), recording);
              return playRecording(recording, (reply) => socket.send(reply));
            }
            if (!writes!.claim("SEND", socket.url(), { message: true }).ok) return void (guard?.active && guard.blocked++);
            sentBy(guard);
            server.send(message);
            // Only a message with a test value starts a recording, and ends the one before it.
            const next = recordings!.start(socket.url(), message);
            if (next) {
              recorder?.end();
              recorder = next;
            }
            return;
          }
          writes!.record("SEND", socket.url());
          sentBy(guard);
          server.send(message);
        } else if (guard?.active) guard.blocked++;
        else {
          sentBy(guard);
          server.send(message);
        }
      });
    });
  }
  return context;
}

export interface LoadResult {
  status: number | null;
  finalUrl: string;
  contentType: string | null;
  /** What held the network of the page while it settled: absent when nothing was slow. */
  settle?: SettleNote;
}

/**
 * Navigate and wait until the page has stopped changing: network quiet, fonts and custom elements ready.
 * `referer` is the page that embeds the address, when an embedded window is opened on its own: a
 * visitor's browser names that page when it loads the window, and a player that may only play on
 * the site refuses without it.
 */
export async function loadPage(page: Page, url: string, referer?: string): Promise<LoadResult> {
  // A session that ran out is not tried again page after page.
  throwIfLoginExpired();
  const options = { waitUntil: "load" as const, ...(referer ? { referer } : {}) };
  // A site that asked for a short pause gets it here. One that is down or refuses the run stops the command, and one that refused for good is not asked: the page is not measured.
  const current = runBlockade();
  const blockade = current?.blockade;
  const refused = await blockade?.pauseInSweep(url);
  if (refused) throw new OriginBlocked(url, refused);
  trackRequests(page);
  let answered = false;
  const sawAnswer = (): void => void (answered = true);
  page.on("response", sawAnswer);
  let response = await gotoEnd(page, url, options)
    .catch(async (error: Error) => {
      // A navigation that waited out its time without a single answer counts as no answer too.
      if (current && error.name === "TimeoutError" && !answered && current.ofSite(url)) current.blockade.failed(url, { distinct: true });
      // The page that made it clear that the site is down is no page that failed.
      throwIfSiteUnavailable();
      throw error;
    })
    .finally(() => page.off("response", sawAnswer));
  if (blockade && response?.status() === 429) {
    // What the site asked for, or the first pause of the doubling: the sweep has no agent waiting on it, and waits a page out.
    const again = await blockade.pauseInSweep(url);
    if (again) throw new OriginBlocked(url, again);
    response = await gotoEnd(page, url, options);
    if (response?.status() === 429) {
      // Still 429 after the pause: the page is no page. Returning it would measure the error page under the
      // name of the real one; the response listener already noted the next pause (#749, review).
      const still = blockade.refuses(url);
      throwIfSiteUnavailable();
      if (still) throw new OriginBlocked(url, still);
      throw new Error(`${url} antwoordde ook na de pauze met 429 (te veel verzoeken); de pagina is niet gemeten`);
    }
  }
  let settle = await settlePage(page);
  // In a run with a login: a page that looks like the login screen is checked, and the page is loaded again when the session still holds.
  // This comes before a refusal is reported: a 401 or 403 on a member page can be the session that ran out, and LoginExpired says what to do.
  if (await watchLogin(page, url)) {
    response = await gotoEnd(page, url, options);
    settle = await settlePage(page);
  }
  // A navigation that a firewall refused is no page of the site: the response listener noted the blockade as the answer
  // came in, and the error page is not measured as the page that was asked for. A reload after a login check may have been allowed again.
  const refusal = blockade?.refuses(url);
  if (refusal?.reason === "refused") {
    throwIfSiteUnavailable();
    throw new OriginBlocked(url, refusal);
  }
  if (await revealOnScroll(page)) settle = (await settlePage(page)) ?? settle;
  return {
    status: response?.status() ?? null,
    finalUrl: page.url(),
    contentType: response?.headers()["content-type"] ?? null,
    ...(settle ? { settle } : {}),
  };
}

/** Steps and pause of the scroll through a page after loading; a page that keeps growing is not followed. */
export const REVEAL = { maxSteps: 40, stepFraction: 0.8, pauseMs: 150, maxHidden: 500 } as const;

/**
 * Scroll once through the page as a visitor does, and back to where it was (the top, or the target of an anchor). Content that a page shows
 * only when it comes into view (an IntersectionObserver that adds a class, a lazy image) is then
 * there for every measurement, as it is for anyone who reads the page; without this, the rule
 * engines, the contrast and the pictures see it hidden. Only the height the page had before the
 * scroll is walked, so an endless list does not keep loading. True when the page was scrolled.
 *
 * Text that an animation on scroll fades in and hides again once it leaves the view (a library
 * that animates on every pass) would be hidden again at the top. Its shown state is taken where
 * it is in view, with its transition run to the end, and kept on the element when the page is back.
 */
export async function revealOnScroll(page: Page): Promise<boolean> {
  const plan = await page
    .evaluate(({ maxSteps, stepFraction }) => {
      const height = document.scrollingElement?.scrollHeight ?? document.body?.scrollHeight ?? 0;
      const step = Math.max(1, Math.floor(window.innerHeight * stepFraction));
      if (height <= window.innerHeight + 1) return null;
      const stops: number[] = [];
      for (let y = step; y < height && stops.length < maxSteps; y += step) stops.push(y);
      stops.push(height);
      return { stops, left: window.scrollX, top: window.scrollY };
    }, REVEAL)
    .catch(() => null); // empty: a document that went away meanwhile is not walked: measureLoaded sees that it went, and loads the page again
  if (!plan) return false;
  await page.evaluate(markHiddenText, REVEAL.maxHidden).catch(() => undefined);
  let shown = 0;
  for (const y of plan.stops) {
    await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" as ScrollBehavior }), y).catch(() => undefined);
    await page.waitForTimeout(REVEAL.pauseMs);
    // empty: the number of the stop before stands
    shown = (await page.evaluate(takeShownState, SHOWN_PROPERTIES).catch(() => null)) ?? shown;
  }
  await page.evaluate(({ left, top }) => window.scrollTo({ left, top, behavior: "instant" as ScrollBehavior }), plan).catch(() => undefined);
  // The page gets the time to hide again what it hides on the way back, before it is kept shown.
  if (shown > 0) await page.waitForTimeout(REVEAL.pauseMs);
  await page.evaluate(keepShownState).catch(() => undefined);
  return true;
}

/** The properties an animation on scroll starts from; the shown state of each is kept. */
const SHOWN_PROPERTIES = ["opacity", "transform", "translate", "scale", "rotate", "visibility", "filter", "clip-path"];

interface HiddenText {
  element: Element;
  shown?: Record<string, string>;
}

declare global {
  interface Window {
    __loepHiddenText?: HiddenText[];
  }
}

/** Mark the outermost elements with text that are fully transparent before the scroll: the ones an animation on scroll may fade in. */
function markHiddenText(max: number): void {
  const hidden: HiddenText[] = [];
  for (const element of document.querySelectorAll("body *")) {
    if (hidden.length >= max) break;
    // What is inside a marked element is hidden with it.
    if (hidden.at(-1)?.element.contains(element)) continue;
    if (getComputedStyle(element).opacity === "0" && element.textContent?.trim()) hidden.push({ element });
  }
  window.__loepHiddenText = hidden;
}

/** For each marked element in view: run its transitions to the end, and take its state when it has become visible. The number of elements with a shown state. */
function takeShownState(properties: readonly string[]): number {
  for (const item of window.__loepHiddenText ?? []) {
    if (item.shown) continue;
    const box = item.element.getBoundingClientRect();
    if (box.bottom <= 0 || box.top >= window.innerHeight || (box.width === 0 && box.height === 0)) continue;
    for (const animation of item.element.getAnimations()) if (animation.effect?.getTiming().iterations !== Infinity) animation.finish();
    const style = getComputedStyle(item.element);
    if (style.opacity === "0") continue;
    item.shown = Object.fromEntries(properties.map((property) => [property, style.getPropertyValue(property)]));
  }
  return (window.__loepHiddenText ?? []).filter((item) => item.shown).length;
}

/** Keep the shown state on the elements that are hiding again, or already hid, once the page is back where it was. */
function keepShownState(): void {
  for (const { element, shown } of window.__loepHiddenText ?? []) {
    if (!shown || !(element instanceof HTMLElement || element instanceof SVGElement)) continue;
    // What the page hides apart from the scroll stays hidden: an element the page marks hidden (a slide that is not shown),
    // or one in a fixed or sticky box, which does not come into view by scrolling (a button to the top that shows lower down).
    if (element.closest('[aria-hidden="true"], [inert]')) continue;
    let pinned = false;
    for (let box: Element | null = element; box && !pinned; box = box.parentElement) pinned = ["fixed", "sticky"].includes(getComputedStyle(box).position);
    if (pinned) continue;
    const style = getComputedStyle(element);
    // A looping animation is left alone: only a transition back, or a state that differs, counts as hiding.
    const hiding = element.getAnimations().some((animation) => animation instanceof CSSTransition) || Object.entries(shown).some(([property, value]) => style.getPropertyValue(property) !== value);
    if (!hiding) continue;
    element.style.setProperty("transition", "none", "important");
    for (const [property, value] of Object.entries(shown)) element.style.setProperty(property, value, "important");
  }
  delete window.__loepHiddenText;
}

/**
 * Run the work on one page, and once more when it fails: a page that loads too slowly once, or a
 * renderer that crashed, must not cost the whole run. A session that ran out is not tried again.
 * With a `crowd` the first try runs together with the other pages and the second try alone.
 * A second failure is thrown: the command decides whether it notes the page as not measured and goes on.
 */
export async function retryOnce<T>(what: string, work: () => Promise<T>, crowd?: Crowd): Promise<T> {
  try {
    return await (crowd ? crowd.together(work) : work());
  } catch (error) {
    // Trying again does not help when the site refused the evaluation.
    if (error instanceof LoginExpired || error instanceof OriginBlocked) throw error;
    process.stderr.write(`retry ${what}: ${firstLineOf(error)}\n`);
    return crowd ? crowd.alone(work) : work();
  }
}

/** The first line of an error: Playwright appends its call log below it. */
export const firstLineOf = (error: unknown): string => ((error as Error)?.message ?? String(error)).split("\n")[0]!;

/** How an embedded window of the sample was measured: where it stands, or on its own with the reason. */
export interface Placement {
  /** The page it stands on, when it was measured there. */
  inPlaceOn: string | null;
  /** Why it was opened on its own instead; null when it was measured in place. */
  apartNl: string | null;
}

const sameDocument = (first: string, second: string): boolean => {
  try {
    const [a, b] = [new URL(first), new URL(second)];
    return a.origin === b.origin && a.pathname === b.pathname;
  } catch {
    return false;
  }
};

/**
 * Load a page of the sample for measuring. `settle` runs when the page in the tab is there:
 * it closes what covers the page. An embedded window is measured where it stands: the page
 * that embeds it is loaded, and what comes back is the frame as a page, so every instrument
 * measures in it what it measures on a page. When the frame is not there (it did not load, or
 * the page no longer embeds it) the window is opened on its own, and the reason comes back.
 * `status` is what the server answered for the page itself; null for a window measured in place.
 */
export async function loadSampled(tab: Page, item: { url: string; embeddedOn?: string[] }, settle: (tab: Page) => Promise<void> = async () => undefined): Promise<{ page: Page; placement: Placement | null; status: number | null }> {
  const on = item.embeddedOn?.[0];
  if (!on) {
    const { status } = await loadPage(tab, item.url);
    await settle(tab);
    return { page: tab, placement: null, status };
  }
  await loadPage(tab, on);
  await settle(tab);
  const frame = tab.frames().find((entry) => entry !== tab.mainFrame() && entry.url() === item.url) ?? tab.frames().find((entry) => entry !== tab.mainFrame() && sameDocument(entry.url(), item.url));
  // empty: the window is then opened on its own, and the placement says why
  const readable = frame ? await frame.evaluate(readableFrame).catch(() => false) : false;
  if (frame && readable) return { page: await frameAsPage(tab, frame), placement: { inPlaceOn: on, apartNl: null }, status: null };
  const { status } = await loadPage(tab, item.url, on);
  await settle(tab);
  return { page: tab, status, placement: { inPlaceOn: null, apartNl: frame ? `het venster op ${on} was niet te lezen` : `op ${on} stond bij het meten geen venster met dit adres, of het laadde daar niet` } };
}

/** What a call into a page says when the document it ran in went away: the page navigated, or reloaded itself. */
const NAVIGATED_AWAY = /Execution context was destroyed|Cannot find context with specified id/;

/** How often a page is loaded and measured in all when it keeps navigating by itself. */
export const SELF_NAVIGATION_TRIES = 2;

/** When the document of a page began: a page that reloaded itself has a new one. Null when the page does not answer. */
// empty: without an answer nobody can tell that the page loaded itself again, and the error of the measurement stands
const documentBeganAt = async (page: Page): Promise<number | null> => answerWithin(2000, page.evaluate(() => performance.timeOrigin), "").catch(() => null);

/**
 * Load a page and measure it. A page that navigates by itself just after loading, such as a check
 * against robots that was passed and then reloads its window, takes away the document that was being
 * measured. A call then fails because its document went away, or because it ran in the new document
 * before that was there. It is then loaded again, in the same browser context, which keeps the cookie
 * the check gave, and measured again. A page that is still navigating by itself the last time is not measured.
 */
export async function measureLoaded<L extends { page: Page }, T>(url: string, load: () => Promise<L>, work: (loaded: L) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    let loaded: L | null = null;
    let began: number | null = null;
    try {
      loaded = await load();
      began = await documentBeganAt(loaded.page);
      return await work(loaded);
    } catch (error) {
      const now = loaded && began !== null ? await documentBeganAt(loaded.page) : null;
      if (!NAVIGATED_AWAY.test(firstLineOf(error)) && (now === null || now === began)) throw error;
      if (attempt >= SELF_NAVIGATION_TRIES) throw new Error(`de pagina laadde zichzelf tijdens het meten steeds opnieuw, ${attempt} keer: ${firstLineOf(error)}`);
      process.stderr.write(`${url} laadde zichzelf opnieuw tijdens het meten en wordt opnieuw gemeten: ${firstLineOf(error)}\n`);
    }
  }
}

/**
 * How long a page may take to answer after it loaded, counted by Node. The wait inside the page runs on
 * the timers of the page, and a script that keeps the browser busy stops those timers and every answer.
 */
export const SETTLE_ANSWER_MS = RENDERING.settleTimeoutMs + 10_000;

/** A page that gave no answer in time: a script of the page may keep the browser busy. The page cannot be used any more. */
export class PageBusy extends Error {
  override name = "PageBusy";
}

/** Begins as the time limit of a command of the session does, which then closes the page. */
export const busyNl = (limitMs: number, when: string): string => `geen antwoord binnen ${limitMs / 1000} seconden${when}: een script van de pagina houdt de browser misschien bezig`;

/** Wait at most `limitMs` for a promise, counted by Node; a promise that is still open then throws a `PageBusy`. */
async function answerWithin<T>(limitMs: number, answer: Promise<T>, reasonNl: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PageBusy(reasonNl)), limitMs);
  });
  try {
    return await Promise.race([answer, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** How long no new component may be defined, and no script be loading, before the settle stops waiting for the rest: those will not come. */
export const DEFINITION_STALL_MS = 1500;

/**
 * Wait until a page that has just loaded has stopped changing, then record the listeners it registered itself.
 * The network counts as quiet without a request that took too long (see `waitForQuietNetwork`); what
 * comes back says which requests those were, or what held the page until the cap, and is null when nothing did.
 * A page that does not answer within `SETTLE_ANSWER_MS` throws a `PageBusy`; the caller closes it.
 */
export async function settlePage(page: Page): Promise<SettleNote | null> {
  if (page.context().browser()?.browserType().name() !== "chromium") await passOnwardPage(page, SETTLE_ANSWER_MS);
  const note = await waitForQuietNetwork(page, RENDERING.settleTimeoutMs);
  const settled = (async (): Promise<void> => {
    const began = performance.now();
    const left = (): number => Math.max(0, RENDERING.settleTimeoutMs - (performance.now() - began));
    // Every element name with a hyphen that is not a component yet. Not each will become one: Angular, Starlight and
    // other frameworks use such names for elements that are never registered. So the wait goes on while definitions
    // still come in or a script is still on its way, and stops once neither happened for a while. Timed here, not in
    // the page, so no timer of the page is touched (2.2.1).
    let waiting = await page
      .evaluate(() => {
        const names = new Set<string>();
        const visit = (root: Document | ShadowRoot): void => {
          for (const element of root.querySelectorAll("*")) {
            if (element.localName.includes("-") && !customElements.get(element.localName)) names.add(element.localName);
            if (element.shadowRoot) visit(element.shadowRoot);
          }
        };
        visit(document);
        return [...names];
      })
      .catch(() => [] as string[]); // empty: a page that went away has nothing to wait for; the freeze below notices a page that no longer answers
    let quietSince = performance.now();
    while (waiting.length > 0 && left() > 0 && (performance.now() - quietSince < DEFINITION_STALL_MS || scriptsInFlight(page) > 0)) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (scriptsInFlight(page) > 0) quietSince = performance.now();
      // empty: a page that went away has nothing left to wait for; the freeze below notices a page that no longer answers
      const still = await page.evaluate((names) => names.filter((name) => !customElements.get(name)), waiting).catch(() => [] as string[]);
      if (still.length < waiting.length) quietSince = performance.now();
      waiting = still;
    }
    await page
      .evaluate(
        (timeout) =>
          Promise.race([
            document.fonts.ready.then(() => undefined),
            // The timer of the page itself, untouched: a wait of the toolbox is not a timer of the site (2.2.1).
            (window as unknown as { __loep?: { wait?: (ms: number) => Promise<void> } }).__loep?.wait?.(timeout) ?? new Promise((resolve) => setTimeout(resolve, timeout)),
          ]),
        left(),
      )
      .catch(() => undefined);
  })();
  await answerWithin(SETTLE_ANSWER_MS, settled, busyNl(SETTLE_ANSWER_MS, " na het laden"));
  // From here on the test browser may register listeners of its own; the page's own are recorded now.
  // Every frame keeps its own count; a frame that cannot run a script, or does not answer, is reported as such when the counts are read.
  for (const frame of page.frames()) {
    const frozen = frame.evaluate(() => (window as unknown as { __loep?: { freezeListeners: () => void } }).__loep?.freezeListeners()).catch(() => undefined);
    await answerWithin(SETTLE_ANSWER_MS, frozen, busyNl(SETTLE_ANSWER_MS, " na het laden")).catch((error: unknown) => {
      // A busy frame of another origin runs apart; a busy page itself cannot be measured.
      if (frame === page.mainFrame()) throw error;
    });
  }
  return note;
}
