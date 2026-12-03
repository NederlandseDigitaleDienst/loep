import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContext, Page, Request, Route } from "playwright";
import { environmentReadOf, launchBrowser, loginCheckContext, wasRefused, type WriteGuard } from "../browser/session.ts";
import { gotoEnd } from "../browser/onward.ts";
import { environmentReadFor } from "../lib/environment-reads.ts";
import { addressAfterLateRedirect, loggedOutReasonNl, logsOut, passwordFieldShows, runLoginMark, setRunLogin, siteOriginsOfRun, type LoginMark } from "../lib/login.ts";
import { scopeHost } from "../lib/origins.ts";
import { fixedReadFor, readDecision, runReads, setRunReads } from "../lib/reads.ts";
import { shieldForRun, type Shield } from "../lib/secrets.ts";
import { approvedReads } from "../lib/sitemodel.ts";
import { isLocalHost, runWrites, setRunWrites, writeAccess, writesForRun } from "../lib/writes.ts";
import { JWT, onSite, runScope, secretLeavesRunNl, setRunScope, type Scope } from "../session/safety.ts";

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
  /** A held request that a read rule of loep would let through once its origin is declared: data the page asks for, or the renewal of the login. */
  dataCall?: true;
}

export interface CheckItem {
  /** Null: not tested, because something before it failed. */
  ok: boolean | null;
  textNl: string;
}

export interface Problem {
  kind: "fell-back" | "second-window" | "unreachable" | "undeclared" | "alias" | "budget" | "held-elsewhere" | "error-answers";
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
/** A run of digits long enough to be a number of a person or a file. */
const LONG_DIGITS = /\d{6,}/g;

/** The path of an address without its query: every alias of the run, a JWT, an opaque code and a long number masked. */
export function maskedPath(url: URL, shield: Shield | null): string {
  let path = url.pathname;
  for (const secret of shield?.secrets ?? []) path = path.replaceAll(secret.alias, "<geheim>");
  return path
    .split("/")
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
  const watch: Watch = { seen: [], heldHere: new WeakMap() };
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
      if (entry.fate === "undeclared") {
        const headers = request.headers();
        if (here === "undeclared" || (await secretLeavesRunNl(context, scope, request)) !== null || (shield !== null && (await carriesAlias(shield, request)))) entry.carriesLogin = true;
        // What a read rule of loep would let through on this origin once it is declared: Connect reads and the renewal of the login.
        if (environmentReadFor({ method, url: url.href, headers, bodyBytes: bodyBytesOf(request) }, { origins: [url.origin], loggedIn: true })) entry.dataCall = true;
      }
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
    watch.seen.push(entry);
  };
  context.on("requestfinished", (request) => void note(request, null));
  context.on("requestfailed", (request) => void note(request, request.failure()?.errorText ?? "failed"));
  return watch;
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
async function openPage(page: Page, mark: LoginMark, url: string, dwellMs: number): Promise<{ fellBackNl: string | null; unreachableNl?: string }> {
  try {
    await gotoEnd(page, url, { waitUntil: "load" });
  } catch (error) {
    return { fellBackNl: null, unreachableNl: errorWithoutAddressNl(error) };
  }
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => undefined);
  await addressAfterLateRedirect(page, mark, url);
  await page.waitForTimeout(dwellMs);
  return { fellBackNl: loggedOutReasonNl(mark, { asked: url, final: page.url(), passwordField: await passwordFieldShows(page) }) };
}

/** Requests of one kind together, with how often they came. */
function grouped(seen: readonly SeenRequest[]): (SeenRequest & { count: number })[] {
  const groups = new Map<string, SeenRequest & { count: number }>();
  for (const entry of seen) {
    const key = JSON.stringify([entry.window, entry.method, entry.origin, entry.path, entry.fate, entry.rule ?? "", entry.status ?? 0, entry.aliasOutside ?? false, entry.carriesLogin ?? false, entry.dataCall ?? false]);
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { ...entry, count: 1 });
  }
  return [...groups.values()];
}

const REPORT_NL = "dit is een fout in loep, niet in jouw invoer. Meld het op https://github.com/NederlandseDigitaleDienst/loep/issues, zonder de naam van de site";

/** What the person types to log in again, with the login page of the run. */
export const loginAgainNl = (runDir: string, mark: Pick<LoginMark, "loginUrl">): string => `loep audit login --run ${runDir} --url ${mark.loginUrl}`;

/**
 * What the person types to make an origin part of the test environment of the run. A run with a declaration adds to it
 * (`writes --add-origin`). A run before its inventory declares it there, together with the origin of the login: a site on
 * this machine with --allow-writes, any other with a declaration by whoever is in charge of it.
 */
export function declareNl(runDir: string, mark: Pick<LoginMark, "origin">, origin: string, hasDeclaration: boolean): string {
  if (hasDeclaration) return `verklaar deze host erbij: loep audit writes --run ${runDir} --add-origin ${origin} --declared-by "<naam>, <functie>"`;
  const extra = origin === mark.origin ? "" : ` --test-environment ${origin}`;
  if (isLocalHost(new URL(mark.origin).hostname)) return `geef de inventaris toestemming om te versturen: loep audit inventory ${mark.origin}/ --out ${runDir} --allow-writes${extra}`;
  return `verklaar de testomgeving bij de inventaris: loep audit inventory ${mark.origin}/ --out ${runDir} --test-environment ${mark.origin}${extra} --declared-by "<naam>, <functie>"`;
}

/** Whether a request is the renewal of a login. */
const renews = (entry: SeenRequest): boolean => entry.rule === "login-refresh" || /(?:^|\/)(?:refresh|token)$/i.test(entry.path);

const exampleNl = (entries: readonly SeenRequest[]): string => {
  const first = entries[0]!;
  return `${first.method} ${first.path}`;
};

export interface ProblemInput {
  mark: Pick<LoginMark, "origin" | "loginUrl">;
  declared: readonly string[];
  sites: readonly string[];
  pages: CheckLoginResult["pages"];
  seen: readonly SeenRequest[];
}

export function problemsOf(runDir: string, input: ProblemInput): Problem[] {
  const problems: Problem[] = [];
  const { mark, declared, sites, pages, seen } = input;
  const hasDeclaration = declared.length > 0;
  const declare = (origin: string): string => declareNl(runDir, mark, origin, hasDeclaration);
  const loginAgain = loginAgainNl(runDir, mark);

  for (const page of pages.filter((entry) => entry.unreachableNl)) {
    problems.push({ kind: "unreachable", blocks: true, textNl: `${page.url} is niet te openen vanaf deze machine (${page.unreachableNl}).`, doNl: "controleer of deze machine de site kan bereiken, bijvoorbeeld via VPN of een toegestaan IP-adres, en draai check-login opnieuw" });
  }

  const first = pages.filter((page) => page.window === 1 && page.fellBackNl);
  const heldRenewal = seen.find((entry) => entry.window === 1 && renews(entry) && entry.fate !== "read" && entry.fate !== "read-rule" && entry.fate !== "failed");
  if (first.length > 0) {
    const page = first[0]!;
    const cause = heldRenewal ? ` loep hield de vernieuwing van de inlog tegen: ${heldRenewal.method} ${heldRenewal.origin}${heldRenewal.path}.` : "";
    const doNl = !heldRenewal ? `log opnieuw in: ${loginAgain}` : heldRenewal.fate === "undeclared" ? declare(heldRenewal.origin) : REPORT_NL;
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

  // Held because the origin is no part of the test environment. Only what the page needs, or what carries the login, may lead to declaring a host:
  // a declared origin gets the values of the login, and a beacon of another party never should.
  const held = new Map<string, SeenRequest[]>();
  for (const entry of seen.filter((candidate) => candidate.fate === "undeclared" && candidate.method !== "OPTIONS")) held.set(entry.origin, [...(held.get(entry.origin) ?? []), entry]);
  for (const [origin, entries] of held) {
    const ofSite = sites.includes(origin);
    const needed = entries.filter((entry) => entry.dataCall || renews(entry) || (entry.carriesLogin && (SAFE.has(entry.method) || !ofSite)));
    if (needed.length > 0) {
      const what = needed.some(renews) ? "vernieuwt de inlog" : needed.some((entry) => entry.dataCall) ? "haalt gegevens op" : "stuurt iets van de inlog mee";
      problems.push({
        kind: "undeclared",
        blocks: true,
        textNl: `De app ${what} bij ${origin} (${needed.length}x, zoals ${exampleNl(needed)}), en die origin is niet samen met de site van de inlog als testomgeving verklaard. loep hield dat tegen, ook in de run: ${needed.some(renews) ? "de inlog verloopt dan" : "wat daar vandaan komt, blijft leeg"}.`,
        doNl: declare(origin),
      });
    } else if (ofSite) {
      problems.push({
        kind: "held-elsewhere",
        blocks: false,
        textNl: `loep hield ${entries.length} verzoeken naar de site zelf tegen die iets kunnen wijzigen, zoals ${exampleNl(entries)}. Zonder verklaarde testomgeving gaat er niets heen; met een verklaring gaan ze in de run van het verzendbudget af.`,
        doNl: `niets als de pagina's zonder werken; anders ${declare(origin)}`,
      });
    } else {
      problems.push({
        kind: "held-elsewhere",
        blocks: false,
        textNl: `${origin} kreeg ${entries.length} verzoeken niet, zoals ${exampleNl(entries)}. Er ging niets van de inlog mee, en de pagina lijkt het niet nodig te hebben.`,
        doNl: "loep houdt dit tegen; hoort deze host bij de testomgeving, verklaar hem dan",
      });
    }
  }

  const aliased = new Map<string, SeenRequest[]>();
  for (const entry of seen.filter((candidate) => candidate.aliasOutside)) aliased.set(entry.origin, [...(aliased.get(entry.origin) ?? []), entry]);
  for (const [origin, entries] of aliased) {
    const statuses = [...new Set(entries.map((entry) => entry.status).filter((status): status is number => status !== undefined))];
    problems.push({
      kind: "alias",
      blocks: true,
      textNl: `Een waarde van de inlog ging naar ${origin} als vervanging van loep, niet als de echte waarde${statuses.length > 0 ? `. De host antwoordde met ${statuses.join(" en ")}` : ""}.`,
      doNl: declared.includes(origin) ? REPORT_NL : declare(origin),
    });
  }

  const budget = grouped(seen.filter((entry) => entry.fate === "budget-write").map((entry) => ({ ...entry, window: 1 as const })));
  if (budget.length > 0) {
    const total = budget.reduce((sum, entry) => sum + entry.count, 0);
    const list = budget.map((entry) => `${entry.method} ${entry.origin}${entry.path} (${entry.count}x)`).join(", ");
    problems.push({
      kind: "budget",
      blocks: true,
      textNl: `${total} verzoeken bij het openen van de pagina's vallen onder geen leesregel van loep. In de run gaan ze van het verzendbudget af, elke keer dat een pagina opent: ${list}. Hier zijn ze tegengehouden.`,
      doNl: `leest de app hier alleen, dan is dit een fout in loep: meld het op https://github.com/NederlandseDigitaleDienst/loep/issues zonder de naam van de site. Verstuurt de pagina bij het openen echt iets, laat die pagina's dan weg met --exclude-path bij de inventaris`,
    });
  }

  const failing = grouped(seen.filter((entry) => (entry.status ?? 0) >= 400 && !entry.aliasOutside).map((entry) => ({ ...entry, window: 1 as const })));
  if (failing.length > 0) {
    problems.push({
      kind: "error-answers",
      blocks: false,
      textNl: `De site antwoordde met een fout op: ${failing.map((entry) => `${entry.method} ${entry.origin}${entry.path} (${entry.status})`).join(", ")}.`,
      doNl: `open dezelfde pagina in je eigen browser. Gaat het daar goed, dan is dit een fout in loep: meld het op https://github.com/NederlandseDigitaleDienst/loep/issues zonder de naam van de site`,
    });
  }
  return problems;
}

const RULE_NL: Record<string, (count: number) => string> = {
  "login-refresh": (count) => `de inlog ${count}x vernieuwd`,
  "connect-rpc-read": (count) => `${count}x gelezen met Connect`,
};

/** The line about what went out: honest about what a read rule of loep sent. */
export function sentNl(seen: readonly SeenRequest[], held: number): string {
  const byRule = new Map<string, number>();
  for (const entry of seen.filter((candidate) => candidate.fate === "read-rule")) byRule.set(entry.rule ?? "", (byRule.get(entry.rule ?? "") ?? 0) + 1);
  const sent = [...byRule].map(([rule, count]) => RULE_NL[rule]?.(count) ?? `${count}x doorgelaten door de leesregel ${rule || "van het sitemodel"}`);
  return `Niets verstuurd dat van het verzendbudget afgaat${sent.length > 0 ? `. Wel verstuurd onder een leesregel van loep: ${sent.join(" en ")}` : ""}${held > 0 ? `. Tegengehouden: ${held} verzoeken of berichten` : ""}`;
}

/** The dry run of the login of a run. Sends only what a read rule of loep lets through, and takes nothing from the budget. */
export async function checkLogin(options: CheckLoginOptions): Promise<CheckLoginResult> {
  const runDir = options.run;
  setRunLogin(runDir);
  const mark = runLoginMark();
  if (!mark) throw new Error(`deze run heeft geen inlog. Log eerst in: loep audit login --run ${runDir} --url <inlogpagina>`);
  const permission = writesForRun(runDir);
  // As every command of the run, but without its logs: the dry run leaves the run as it was.
  setRunWrites(permission ? writeAccess(runDir, permission, "check-login") : null);
  setRunReads(approvedReads(runDir), null, null);
  const declared = runWrites()?.origins ?? [];
  const sites = [...new Set([...siteOriginsOfRun(runDir), mark.origin])];
  // The scope of the sweep, from the inventory; before it, the site of the login alone, as the inventory will set it.
  setRunScope(runDir);
  const siteHosts = sites.map((origin) => scopeHost(new URL(origin)));
  const scope = runScope() ?? { hosts: siteHosts, siteHosts, runDir };
  const pages = pagesToCheck(runDir, mark, options.urls ?? [], options.maxInventoryPages ?? DEFAULT_INVENTORY_PAGES);
  const dwellMs = options.dwellMs ?? DEFAULT_DWELL_MS;
  const browser = options.browser ?? (await launchBrowser());
  const opened: CheckLoginResult["pages"] = [];
  const seen: SeenRequest[] = [];
  let socketFramesHeld = 0;
  let secondTested = false;
  try {
    for (const window of [1, 2] as const) {
      // The second window only asks whether the stored session still holds after the first one used it; it has nothing to say when the first fell back.
      if (window === 2 && opened.some((page) => page.url === mark.landingUrl && (page.fellBackNl || page.unreachableNl))) break;
      secondTested = window === 2;
      const guard: WriteGuard = { active: true, blocked: 0 };
      const context = await loginCheckContext(browser, guard);
      const watch = await watchContext(context, window, scope, declared, runDir);
      try {
        const page = await context.newPage();
        for (const url of window === 1 ? pages : [mark.landingUrl]) opened.push({ url, window, ...(await openPage(page, mark, url, dwellMs)) });
      } finally {
        await context.close().catch(() => undefined);
      }
      socketFramesHeld += guard.blocked;
      seen.push(...watch.seen);
    }
  } finally {
    setRunScope(null);
    if (!options.browser) await browser.close().catch(() => undefined);
  }
  const problems = problemsOf(runDir, { mark, declared, sites, pages: opened, seen });
  const has = (kind: Problem["kind"]): boolean => problems.some((problem) => problem.kind === kind && problem.blocks);
  const held = seen.filter((entry) => !["read", "read-rule", "failed"].includes(entry.fate)).length + socketFramesHeld;
  const firstFails = has("fell-back") || has("unreachable");
  const checks: CheckItem[] = [
    { ok: !firstFails, textNl: firstFails ? "De inlog houdt niet in een nieuw browservenster van loep" : "De inlog houdt in een nieuw browservenster van loep" },
    secondTested
      ? { ok: !has("second-window"), textNl: has("second-window") ? "Een tweede venster met dezelfde inlog valt terug op het inlogscherm" : "De inlog houdt ook in een tweede venster, na het eerste" }
      : { ok: null, textNl: "Een tweede venster met dezelfde inlog: niet getoetst, want het eerste viel al terug" },
    { ok: !has("undeclared"), textNl: has("undeclared") ? "De app heeft een origin nodig die geen verklaarde testomgeving is" : "Elke origin die de app nodig heeft, is verklaard" },
    { ok: !has("alias"), textNl: has("alias") ? "Een waarde van de inlog komt niet echt aan bij de host die erom vraagt" : "Waarden van de inlog komen echt aan waar de app ze heen stuurt" },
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
