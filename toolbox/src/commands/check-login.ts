import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContext, Page, Request, Route } from "playwright";
import { environmentReadOf, launchBrowser, loginCheckContext, testEnvironmentOf, wasRefused, type WriteGuard } from "../browser/session.ts";
import { gotoEnd } from "../browser/onward.ts";
import { addressAfterLateRedirect, loggedOutReasonNl, logsOut, passwordFieldShows, runLoginMark, setRunLogin, siteOriginsOfRun, type LoginMark } from "../lib/login.ts";
import { fixedReadFor, readDecision, runReads, setRunReads } from "../lib/reads.ts";
import { shieldForRun, type Shield } from "../lib/secrets.ts";
import { approvedReads } from "../lib/sitemodel.ts";
import { scopeHost } from "../lib/origins.ts";
import { runWrites, setRunWrites, writeAccess, writesForRun } from "../lib/writes.ts";
import { secretLeavesRunNl } from "../session/safety.ts";

/**
 * The dry run of a login (`loep audit check-login`): before the inventory, open the landing page and a few pages in the
 * context loep checks the login in (`loginCheckContext`), with every write held back and counted instead of sent. It
 * finds at once what a person would otherwise meet one failure at a time: a session that falls back in a fresh window,
 * an API host that was not declared, a stored value of the login that reaches an API as its alias, a call that no read
 * rule covers and that would take the budget for sending, and a session that a second window can no longer use.
 * Nothing goes to the budget or the logs of the run, and no body, header value or query is kept: only method, origin and path.
 */

/** What loep did with one request in the dry run. */
export type Fate =
  /** A GET or HEAD that went. */
  | "read"
  /** A request that may change something, let through by a read rule (`rule`). */
  | "read-rule"
  /** To a declared origin, covered by no read rule: in the run it takes from the budget for sending. Held here. */
  | "budget-write"
  /** To a host that is not declared: held, in the run too. */
  | "undeclared"
  /** It logs out: never sent. */
  | "logout"
  /** Held for another reason of the run, such as a blockade or a part of the site that is left out. */
  | "held"
  /** The network failed, not loep. */
  | "failed";

export interface SeenRequest {
  /** The first fresh window, or the second that starts from the same stored session after it. */
  window: 1 | 2;
  method: string;
  origin: string;
  /** Without query, and with any value of the run in it replaced. */
  path: string;
  fate: Fate;
  rule?: string;
  /** The answer, for a request that went. */
  status?: number;
  /** A value of the login went as the alias of loep to a host where the boundary does not put the real value. */
  aliasOutside?: true;
}

export interface CheckItem {
  ok: boolean;
  textNl: string;
}

export interface Problem {
  kind: "fell-back" | "second-window" | "unreachable" | "undeclared" | "alias" | "budget" | "error-answers";
  /** Whether the run should wait for this: exit code 1. */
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

/** The registrable part of a host, roughly: the last two labels. Only to tell an API of the site from another party for the weight of a finding, never for a decision about trust. */
const domainOf = (host: string): string => host.split(".").slice(-2).join(".");

/** The path of an address without its query, with every alias of the run in it replaced. */
function pathOf(url: URL, shield: Shield | null): string {
  let path = url.pathname;
  for (const secret of shield?.secrets ?? []) path = path.replaceAll(secret.alias, "<geheim>");
  return path;
}

/** The pages the dry run opens: the landing page first, then those of the inventory, then those asked for. */
export function pagesToCheck(runDir: string, mark: LoginMark, urls: readonly string[], maxInventory: number): string[] {
  const path = join(runDir, "inventory.json");
  const found = existsSync(path) ? ((JSON.parse(readFileSync(path, "utf8")) as { pages?: { url: string }[] }).pages ?? []).map((page) => page.url) : [];
  return [...new Set([mark.landingUrl, ...found.slice(0, maxInventory), ...urls])];
}

interface Watch {
  seen: SeenRequest[];
  /** Requests that the route of the dry run held back because a secret would go to a host that is not declared. */
  refusedHere: WeakSet<Request>;
}

/**
 * Note what happens to every request of a context, and hold back a GET that would carry a secret of the run to a host
 * that is neither the site nor declared: a session of the run refuses that too, and the dry run sends no secret anywhere
 * the run would not. Registered after the routes of the context, so it is asked first.
 */
async function watchContext(context: BrowserContext, window: 1 | 2, sites: readonly string[], declared: readonly string[], runDir: string): Promise<Watch> {
  const watch: Watch = { seen: [], refusedHere: new WeakSet() };
  const shield = shieldForRun(runDir);
  const known = (url: string): boolean => {
    try {
      const origin = new URL(url).origin;
      return sites.includes(origin) || declared.includes(origin);
    } catch {
      return true;
    }
  };
  const hosts = [...sites, ...declared].map((origin) => scopeHost(new URL(origin)));
  const scope = { hosts, siteHosts: hosts, runDir };
  await context.route("**/*", async (route: Route) => {
    const request = route.request();
    if (!SAFE.has(request.method()) || !/^https?:/.test(request.url()) || known(request.url())) return route.fallback();
    if ((await secretLeavesRunNl(context, scope, request)) === null) return route.fallback();
    watch.refusedHere.add(request);
    return (request.isNavigationRequest() ? route.fulfill({ status: 204, body: "" }) : route.abort("blockedbyclient")).catch(() => undefined);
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
    const held = watch.refusedHere.has(request) || wasRefused(request) || (failure !== null && BLOCKED.test(failure));
    const entry: SeenRequest = { window, method, origin: url.origin, path: pathOf(url, shield), fate: "read" };
    if (held) {
      if (logsOut(url.href)) entry.fate = "logout";
      else if (watch.refusedHere.has(request) || !known(url.href)) entry.fate = "undeclared";
      else if (SAFE.has(method) || method === "OPTIONS") entry.fate = "held";
      else entry.fate = declared.includes(url.origin) ? "budget-write" : "held";
    } else if (failure !== null) entry.fate = "failed";
    else {
      if (!SAFE.has(method)) {
        entry.fate = "read-rule";
        const rule = environmentReadOf(context, request)?.id ?? fixedReadFor(method, url.href, request.headers())?.id ?? readDecision(runReads(), method, url.href, request.headers(), null)?.rule.id;
        if (rule) entry.rule = rule;
      }
      if (response) entry.status = response.status();
      if (shield && (await carriesAliasOutside(shield, request))) entry.aliasOutside = true;
    }
    watch.seen.push(entry);
  };
  context.on("requestfinished", (request) => void note(request, null));
  context.on("requestfailed", (request) => void note(request, request.failure()?.errorText ?? "failed"));
  return watch;
}

/** Whether a request carries the alias of a value that the boundary does not swap for its real value at that address. */
async function carriesAliasOutside(shield: Shield, request: Request): Promise<boolean> {
  const headers = await request.allHeaders().catch(() => request.headers());
  let body: string | null = null;
  try {
    body = request.postData();
  } catch {
    // A body that is no text holds no alias loep can name.
  }
  const parts = [request.url(), ...Object.values(headers), ...(body ? [body] : [])];
  const reaching = new Set(shield.reaching(request.url()).secrets.map((secret) => secret.alias));
  return shield.secrets.some((secret) => !reaching.has(secret.alias) && parts.some((part) => part.includes(secret.alias)));
}

/** Open a page as the check of the login does, wait for the app to settle and stay a moment: why it fell back, or null. */
async function openPage(page: Page, mark: LoginMark, url: string, dwellMs: number): Promise<{ fellBackNl: string | null; unreachableNl?: string }> {
  try {
    await gotoEnd(page, url, { waitUntil: "load" });
  } catch (error) {
    return { fellBackNl: null, unreachableNl: ((error as Error).message ?? String(error)).split("\n")[0]! };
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
    const key = JSON.stringify([entry.window, entry.method, entry.origin, entry.path, entry.fate, entry.rule ?? "", entry.status ?? 0, entry.aliasOutside ?? false]);
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { ...entry, count: 1 });
  }
  return [...groups.values()];
}

const REPORT_NL = "fout in loep, niet in jouw invoer: meld het op https://github.com/MinBZK/loep/issues, zonder de naam van de site";

/**
 * What the person types to add a host to the test environment of the run: a run that has a declaration adds to it, a run
 * before its inventory names the host there with the other origins of the test environment.
 */
export const addOriginNl = (runDir: string, origin: string, hasDeclaration: boolean): string =>
  hasDeclaration ? `verklaar deze host erbij: loep audit writes --run ${runDir} --add-origin ${origin} --declared-by "<naam>, <functie>"` : `verklaar deze host bij de inventaris, naast de andere origins van de testomgeving: --test-environment ${origin}`;

/** Whether a request is the renewal of a login. */
const renews = (entry: SeenRequest): boolean => entry.rule === "login-refresh" || /(?:^|\/)(?:refresh|token)$/i.test(entry.path);

export function problemsOf(runDir: string, input: { declared: readonly string[]; sites: readonly string[]; pages: CheckLoginResult["pages"]; seen: readonly SeenRequest[] }): Problem[] {
  const problems: Problem[] = [];
  const { declared, sites, pages, seen } = input;
  const siteDomains = new Set(sites.map((origin) => domainOf(new URL(origin).hostname)));
  const ofApp = (origin: string, entries: readonly SeenRequest[]): boolean => siteDomains.has(domainOf(new URL(origin).hostname)) || entries.some((entry) => !SAFE.has(entry.method));

  for (const page of pages.filter((entry) => entry.unreachableNl)) {
    problems.push({ kind: "unreachable", blocks: true, textNl: `${page.url} is niet te openen vanaf deze machine (${page.unreachableNl}).`, doNl: "controleer of deze machine de site kan bereiken, bijvoorbeeld via VPN of een toegestaan IP-adres, en draai check-login opnieuw" });
  }

  const first = pages.filter((page) => page.window === 1 && page.fellBackNl);
  const heldRenewal = seen.find((entry) => entry.window === 1 && renews(entry) && entry.fate !== "read" && entry.fate !== "read-rule");
  if (first.length > 0) {
    const page = first[0]!;
    const cause = heldRenewal ? ` loep hield de vernieuwing van de inlog tegen: ${heldRenewal.method} ${heldRenewal.origin}${heldRenewal.path}.` : "";
    const doNl = heldRenewal
      ? heldRenewal.fate === "undeclared"
        ? addOriginNl(runDir, heldRenewal.origin, declared.length > 0)
        : REPORT_NL
      : `log opnieuw in: loep audit login --run ${runDir}`;
    problems.push({ kind: "fell-back", blocks: true, textNl: `De inlog houdt niet in een nieuw browservenster van loep: ${page.url} viel terug op het inlogscherm (${page.fellBackNl}).${cause}`, doNl });
  }

  const second = pages.find((page) => page.window === 2 && page.fellBackNl);
  if (second && first.length === 0) {
    const renewed = seen.some((entry) => entry.window === 1 && renews(entry) && (entry.fate === "read" || entry.fate === "read-rule"));
    problems.push({
      kind: "second-window",
      blocks: true,
      textNl: renewed
        ? "Deze site vervangt de inlog bij elke vernieuwing. Het eerste venster vernieuwde de inlog, en daarna viel een tweede venster met dezelfde opgeslagen inlog terug op het inlogscherm. loep kan dan niet met meer browsers tegelijk werken."
        : `Een tweede venster met dezelfde opgeslagen inlog viel terug op het inlogscherm (${second.fellBackNl}), terwijl het eerste ingelogd bleef.`,
      doNl: "vraag de beheerder om een langere sessie voor het testaccount, of laat loep met één browser werken (--at-once 1)",
    });
  }

  const undeclared = new Map<string, SeenRequest[]>();
  for (const entry of seen.filter((candidate) => candidate.fate === "undeclared")) undeclared.set(entry.origin, [...(undeclared.get(entry.origin) ?? []), entry]);
  for (const [origin, entries] of undeclared) {
    const app = ofApp(origin, entries);
    problems.push({
      kind: "undeclared",
      blocks: app,
      textNl: app
        ? `De app vroeg ${entries.length} keer iets aan ${origin}, en die host staat niet in de verklaring. loep hield dat tegen, dus wat daar vandaan komt, blijft leeg.`
        : `Een andere partij, ${origin}, kreeg ${entries.length} keer niets: het verzoek droeg iets van de inlog. Dat is meestal goed zo.`,
      doNl: app ? addOriginNl(runDir, origin, declared.length > 0) : "niets, tenzij deze host bij de testomgeving hoort: dan " + addOriginNl(runDir, origin, declared.length > 0),
    });
  }

  const aliased = new Map<string, SeenRequest[]>();
  for (const entry of seen.filter((candidate) => candidate.aliasOutside)) aliased.set(entry.origin, [...(aliased.get(entry.origin) ?? []), entry]);
  for (const [origin, entries] of aliased) {
    const statuses = [...new Set(entries.map((entry) => entry.status).filter((status): status is number => status !== undefined))];
    problems.push({
      kind: "alias",
      blocks: true,
      textNl: `Een waarde van de inlog ging naar ${origin} als vervanging van loep, niet als de echte waarde${statuses.length > 0 ? `. De host antwoordde met ${statuses.join(" en ")}` : ""}.`,
      doNl: declared.includes(origin) ? REPORT_NL : addOriginNl(runDir, origin, declared.length > 0),
    });
  }

  const budget = grouped(seen.filter((entry) => entry.fate === "budget-write").map((entry) => ({ ...entry, window: 1 as const })));
  if (budget.length > 0) {
    const total = budget.reduce((sum, entry) => sum + entry.count, 0);
    const list = budget.map((entry) => `${entry.method} ${entry.origin}${entry.path} (${entry.count}x)`).join(", ");
    problems.push({
      kind: "budget",
      blocks: true,
      textNl: `${total} verzoeken vallen onder geen leesregel van loep en gaan in de run van het verzendbudget af: ${list}. Hier zijn ze tegengehouden.`,
      doNl: `leest de app hier alleen gegevens, dan is het een ${REPORT_NL}`,
    });
  }

  const failing = grouped(seen.filter((entry) => (entry.status ?? 0) >= 400 && !entry.aliasOutside).map((entry) => ({ ...entry, window: 1 as const })));
  if (failing.length > 0) {
    problems.push({
      kind: "error-answers",
      blocks: false,
      textNl: `De site antwoordde met een fout op: ${failing.map((entry) => `${entry.method} ${entry.origin}${entry.path} (${entry.status})`).join(", ")}.`,
      doNl: "open dezelfde pagina in je eigen browser; gaat het daar goed, dan is het een " + REPORT_NL,
    });
  }
  return problems;
}

/** The dry run of the login of a run. Sends nothing that could change something, and takes nothing from the budget. */
export async function checkLogin(options: CheckLoginOptions): Promise<CheckLoginResult> {
  const runDir = options.run;
  setRunLogin(runDir);
  const mark = runLoginMark();
  if (!mark) throw new Error(`deze run heeft geen inlog. Log eerst in: loep audit login --run ${runDir}`);
  const permission = writesForRun(runDir);
  // As every command of the run, but without its logs: the dry run leaves the run as it was.
  setRunWrites(permission ? writeAccess(runDir, permission, "check-login") : null);
  setRunReads(approvedReads(runDir), null, null);
  const declared = runWrites()?.origins ?? [];
  const sites = [...new Set([...siteOriginsOfRun(runDir), mark.origin])];
  const pages = pagesToCheck(runDir, mark, options.urls ?? [], options.maxInventoryPages ?? DEFAULT_INVENTORY_PAGES);
  const dwellMs = options.dwellMs ?? DEFAULT_DWELL_MS;
  const browser = options.browser ?? (await launchBrowser());
  const opened: CheckLoginResult["pages"] = [];
  const seen: SeenRequest[] = [];
  let socketFramesHeld = 0;
  let environmentInCheck = false;
  try {
    for (const window of [1, 2] as const) {
      const guard: WriteGuard = { active: true, blocked: 0 };
      const context = await loginCheckContext(browser, guard);
      if (window === 1) environmentInCheck = (testEnvironmentOf(context)?.origins.length ?? 0) > 0;
      const watch = await watchContext(context, window, sites, declared, runDir);
      try {
        const page = await context.newPage();
        // The second window only asks whether the stored session still holds after the first one used it.
        for (const url of window === 1 ? pages : [mark.landingUrl]) opened.push({ url, window, ...(await openPage(page, mark, url, dwellMs)) });
      } finally {
        await context.close().catch(() => undefined);
      }
      socketFramesHeld += guard.blocked;
      seen.push(...watch.seen);
    }
  } finally {
    if (!options.browser) await browser.close().catch(() => undefined);
  }
  const problems = problemsOf(runDir, { declared, sites, pages: opened, seen });
  const has = (kind: Problem["kind"]): boolean => problems.some((problem) => problem.kind === kind && problem.blocks);
  const held = seen.filter((entry) => !["read", "read-rule", "failed"].includes(entry.fate)).length + socketFramesHeld;
  const checks: CheckItem[] = [
    { ok: !has("fell-back") && !has("unreachable"), textNl: has("fell-back") || has("unreachable") ? "De inlog houdt niet in een nieuw browservenster van loep" : "De inlog houdt in een nieuw browservenster van loep" },
    { ok: !has("second-window"), textNl: has("second-window") ? "Een tweede venster met dezelfde inlog valt terug op het inlogscherm" : "De inlog houdt ook in een tweede venster, na het eerste" },
    ...(declared.length > 0 ? [{ ok: environmentInCheck, textNl: environmentInCheck ? "De controle of de inlog nog houdt, leest met de regels van de testomgeving" : "De controle of de inlog nog houdt, kent de testomgeving niet: dat is een fout in loep" }] : []),
    { ok: !has("undeclared"), textNl: has("undeclared") ? "De app vraagt gegevens aan een host die niet verklaard is" : "Elke host waar de app gegevens vraagt, is verklaard" },
    { ok: !has("alias"), textNl: has("alias") ? "Een waarde van de inlog komt niet echt aan bij de host die erom vraagt" : "Waarden van de inlog komen echt aan waar de app ze heen stuurt" },
    { ok: !has("budget"), textNl: has("budget") ? "Gewoon kijken kost in de run al verzendbudget" : "Gewoon kijken kost geen verzendbudget" },
    { ok: true, textNl: `Er is niets verstuurd dat iets kan wijzigen${held > 0 ? `: ${held} verzoeken of berichten tegengehouden` : ""}` },
  ];
  return { run: runDir, ok: !problems.some((problem) => problem.blocks), pages: opened, checks, problems, requests: grouped(seen), socketFramesHeld };
}

const FATE_NL: Record<Fate, string> = {
  read: "gelezen",
  "read-rule": "doorgelaten door een leesregel",
  "budget-write": "zou van het verzendbudget afgaan",
  undeclared: "tegengehouden: host niet verklaard",
  logout: "tegengehouden: logt uit",
  held: "tegengehouden door de run",
  failed: "mislukt in het netwerk",
};

/** The result for a person: a checklist, then each problem with what to do. With `details` every request too. */
export function checkLoginNl(result: CheckLoginResult, details = false): string {
  const lines = ["Proef van de inlog", "", ...result.checks.map((check) => `${check.ok ? "✓ goed" : "✗ fout"}: ${check.textNl}`)];
  if (result.problems.length > 0) {
    lines.push("", result.ok ? "Om naar te kijken:" : "Eerst oplossen:");
    for (const problem of result.problems) lines.push("", `${problem.blocks ? "✗" : "!"} ${problem.textNl}`, `  Wat je doet: ${problem.doNl}`);
  }
  if (details) {
    lines.push("", "Alle verzoeken (methode, adres zonder query, wat loep deed):");
    for (const entry of result.requests) lines.push(`  venster ${entry.window}: ${entry.method} ${entry.origin}${entry.path}: ${FATE_NL[entry.fate]}${entry.rule ? ` (${entry.rule})` : ""}${entry.status ? `, antwoord ${entry.status}` : ""}${entry.aliasOutside ? ", met een vervanging van loep" : ""}${entry.count > 1 ? `, ${entry.count}x` : ""}`);
  }
  lines.push("", result.ok ? "Niets houdt de inventaris tegen." : `Los de punten hierboven op en draai daarna opnieuw: loep audit check-login --run ${result.run}`);
  return `${lines.join("\n")}\n`;
}
