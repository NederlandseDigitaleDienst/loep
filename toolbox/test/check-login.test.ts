import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { confirmLogin, launchBrowser } from "../src/browser/session.ts";
import { checkLogin, checkLoginNl, declareNl, errorWithoutAddressNl, inventoryStartOf, maskedPath, NoLoginError, problemsOf, sentNl, shellQuoted, type CheckLoginResult } from "../src/commands/check-login.ts";
import { inventory } from "../src/commands/inventory.ts";
import type { Terminal } from "../src/lib/recorded.ts";
import { announceSiteOrigins, LOGIN_SESSION_FILE, setRunLogin, siteOriginsOfRun, type LoginSession } from "../src/lib/login.ts";
import { setFixedReads, setRunReads, type FixedRead } from "../src/lib/reads.ts";
import { registerGuarded } from "../src/lib/secrets.ts";
import { decideWrites, extendDeclaration, setRunWrites, writeAccess, writeOriginsOf, WRITES_LOG, type WritePermission } from "../src/lib/writes.ts";
import { originsOfRun } from "../src/lib/origins.ts";

// A single-page app behind a login on test hosts of this machine. The app reads its data with a Connect call to an API on a
// host of its own, with the token it keeps in localStorage, and renews its session with a POST to /auth/refresh. Each test
// declares another part of it, and the dry run has to say exactly what is wrong, and send nothing that could change something.

const REAL_COOKIE = "c0ffee7d8e9f4a1b2c3d4e5f60718293";
const REAL_TOKEN = "t0k3n9a8b7c6d5e4f3a2b1c0d9e8f7a6";

let server: Server;
let port: number;
let scratch: string;
let browser: Browser;
/** Every request that reached the server, without bodies. */
const received: { host: string; method: string; path: string; authorization?: string }[] = [];
/** The session cookies the app takes. Renewal replaces them all when `rotate` is on. */
let validCookies = new Set([REAL_COOKIE]);
let rotate = false;

const at = (host: string, path = ""): string => `http://${host}.example.localhost:${port}${path}`;
const html = (body: string): string => `<!doctype html><html lang="nl"><head><title>App</title></head><body>${body}</body></html>`;
const LIST = "/app.v1.ItemService/ListItems";
const JWT_IN_PAGE = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig";

/** The script of the app: get the data with the token from localStorage, then renew the session, and on /opslaan save a draft. */
const appScript = (): string => `<script>
  const JWT_IN_PAGE = "${JWT_IN_PAGE}";
  const token = localStorage.getItem("token");
  fetch(${JSON.stringify(at("api", LIST))}, { method: "POST", headers: { "content-type": "application/json", "connect-protocol-version": "1", authorization: "Bearer " + token }, body: "{}" })
    .then((answer) => { document.querySelector("main").dataset.items = String(answer.status); }, () => undefined);
  fetch("/auth/refresh", { method: "POST", credentials: "include" }).catch(() => undefined);
  if (location.pathname === "/opslaan") fetch("/api/concept/save", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => undefined);
  // An API that is read with GET and the token, on a host of the test environment or of another domain.
  if (location.pathname === "/gegevens") fetch(${JSON.stringify(`http://data.example.localhost:PORT/v1/items`)}.replace("PORT", location.port), { headers: { authorization: "Bearer " + token } }).catch(() => undefined);
  if (location.pathname === "/elders") fetch(${JSON.stringify(`http://data.anders.localhost:PORT/v1/items`)}.replace("PORT", location.port), { headers: { authorization: "Bearer " + token } }).catch(() => undefined);
  if (location.pathname === "/post") fetch("/mail/bevestig").catch(() => undefined);
  // A counter and a pixel of another party that copy the address of the page, with a token in it.
  if (location.pathname === "/teller") { fetch("http://rum.anders.localhost:" + location.port + "/collect", { method: "POST", body: JSON.stringify({ url: "/x?t=" + JWT_IN_PAGE }) }).catch(() => undefined); new Image().src = "http://pixel.anders.localhost:" + location.port + "/p.gif?dl=" + encodeURIComponent("/x?t=" + JWT_IN_PAGE); }
  // A survey of another party that a fixed read rule of loep covers, with a token of the page and the stored token in its body.
  if (location.pathname === "/enquete") fetch("http://localhost:" + location.port + "/StartSurvey", { method: "POST", body: JSON.stringify({ page: "/x?t=" + JWT_IN_PAGE, token: localStorage.getItem("token") }) }).catch(() => undefined);
</script>`;

before(async () => {
  scratch = mkdtempSync(join(tmpdir(), "loep-check-login-"));
  server = createServer((request, response) => {
    const host = (request.headers.host ?? "").split(".")[0]!;
    const path = new URL(request.url ?? "/", "http://x").pathname;
    received.push({ host, method: request.method ?? "", path, ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}) });
    const cookie = /sessie=([^;]+)/.exec(request.headers.cookie ?? "")?.[1];
    const cors = { "access-control-allow-origin": request.headers.origin ?? "*", "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, connect-protocol-version, authorization", "access-control-allow-methods": "GET, POST" };
    if (host === "api" || host === "data") {
      if (request.method === "OPTIONS") return void response.writeHead(204, cors).end();
      // The API knows the real token only: an alias of loep is no token.
      const ok = request.headers.authorization === `Bearer ${REAL_TOKEN}`;
      return void request.resume().on("end", () => response.writeHead(ok ? 200 : 400, { ...cors, "content-type": "application/json" }).end(ok ? '{"items":[]}' : '{"error":"bad token"}'));
    }
    if (path === "/auth/refresh" && request.method === "POST") {
      if (!cookie || !validCookies.has(cookie)) return void response.writeHead(401).end();
      const next = rotate ? `${REAL_COOKIE.slice(0, 20)}${Date.now().toString(16).padStart(12, "0")}` : cookie;
      if (rotate) validCookies = new Set([next]);
      return void response.writeHead(200, { "set-cookie": `sessie=${next}; Path=/; HttpOnly` }).end();
    }
    if (request.method !== "GET") return void request.resume().on("end", () => response.writeHead(200).end("{}"));
    // A page of a site without a login that asks a survey on its own host, with an authorization header of its own.
    if (path === "/eigen") return void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html(`<main><h1>Eigen</h1></main><script>fetch("/StartSurvey", { method: "POST", headers: { authorization: "Bearer eigen" }, body: "{}" }).catch(() => undefined);</script>`));
    if (path === "/login") return void response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html(`<form><label>Wachtwoord <input type="password"></label></form>`));
    if (!cookie || !validCookies.has(cookie)) return void response.writeHead(302, { location: "/login" }).end();
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html(`<main><h1>Overzicht</h1></main>${appScript()}`));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  browser = await launchBrowser();
});

after(async () => {
  setRunLogin(null);
  setRunWrites(null);
  setRunReads([], null, null);
  await browser?.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(scratch, { recursive: true, force: true });
});

let runs = 0;
/**
 * A run with a stored login on the app and a declaration of `declared`. `local`: declared as a site on this machine,
 * which gets no value of the login on its other hosts; otherwise as a test environment a person declared.
 */
function runWith(declared: string[], options: { local?: boolean; landing?: string } = {}): string {
  const run = join(scratch, `run-${++runs}`);
  mkdirSync(run, { recursive: true });
  const app = at("app");
  const mark = { origin: app, loginUrl: `${app}/login`, landingUrl: `${app}${options.landing ?? "/overzicht"}`, role: "beheerder", loggedInAt: new Date().toISOString() };
  const session: LoginSession = {
    schema: "loep/login-session/1",
    ...mark,
    storageState: {
      cookies: [{ name: "sessie", value: REAL_COOKIE, domain: `app.example.localhost`, path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }],
      origins: [{ origin: app, localStorage: [{ name: "token", value: REAL_TOKEN }] }],
    },
  };
  writeFileSync(join(run, LOGIN_SESSION_FILE), JSON.stringify(session));
  const [first, ...rest] = declared;
  const writes: WritePermission | undefined = first
    ? { origin: first, ...(rest.length > 0 ? { alsoOrigins: rest } : {}), local: options.local ?? false, declaredBy: options.local ? null : { name: "Iemand", role: "beheerder testomgeving" }, declaredAt: new Date().toISOString(), maxWrites: 5, spacingSeconds: 0 }
    : undefined;
  writeFileSync(join(run, "manifest.json"), JSON.stringify({ steps: [], login: mark, ...(writes ? { writes } : {}) }));
  return run;
}

const check = (run: string): Promise<CheckLoginResult> => checkLogin({ run, browser, dwellMs: 800 });
const kinds = (result: CheckLoginResult): string[] => result.problems.filter((problem) => problem.blocks).map((problem) => problem.kind).sort();

test("an app whose every host is declared passes: the data arrives, the refresh is a read, a second window still holds", { timeout: 120_000 }, async () => {
  validCookies = new Set([REAL_COOKIE]);
  const run = runWith([at("app"), at("api")]);
  const result = await check(run);
  assert.ok(result.checks.some((item) => item.ok && /^Geen gegevensverzoek met de inlog/.test(item.textNl)), "the list says what it checked");
  assert.deepEqual(kinds(result), [], checkLoginNl(result, true));
  assert.equal(result.ok, true);
  const refresh = result.requests.find((entry) => entry.path === "/auth/refresh" && entry.window === 1);
  assert.equal(refresh?.fate, "read-rule");
  assert.equal(refresh?.rule, "login-refresh");
  assert.equal(result.requests.find((entry) => entry.path === LIST)?.rule, "connect-rpc-read");
  assert.equal(result.requests.find((entry) => entry.path === LIST)?.status, 200, "the real token arrived");
  const text = checkLoginNl(result);
  assert.match(text, /✓ goed: De inlog houdt in een nieuw browservenster van loep/);
  assert.match(text, /✓ goed: De inlog houdt ook in een tweede venster, na het eerste/);
  assert.match(text, /Niets houdt de inventaris tegen/);
  assert.doesNotMatch(text, /\u2014/);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(`${REAL_TOKEN}|${REAL_COOKIE}`), "no value of the login in the result");
});

test("an API host that was not declared is held back, and the person is told to declare it", { timeout: 120_000 }, async () => {
  validCookies = new Set([REAL_COOKIE]);
  const run = runWith([at("app")]);
  const before = received.filter((entry) => entry.host === "api" && entry.method === "POST").length;
  const result = await check(run);
  assert.equal(result.ok, false);
  assert.deepEqual(kinds(result), ["undeclared"]);
  const problem = result.problems.find((entry) => entry.kind === "undeclared")!;
  // A local origin is never declared, and the token of the login goes only to the site: the API joins the site, with a permission of its own.
  assert.equal(problem.doNl, `laat deze host meedoen als deel van de site (dan komen de pagina's van die host ook in de inventaris en in het rapport): loep audit inventory ${at("app")}/ --out ${run} --also-origin ${at("api")} --allow-writes --test-environment ${at("api")}`);
  assert.equal(received.filter((entry) => entry.host === "api" && entry.method === "POST").length, before, "nothing reached the undeclared API");
  assert.match(checkLoginNl(result), /✗ fout: De app haalt gegevens op of vernieuwt de inlog bij een host buiten de testomgeving/);
});

test("a value of the login that reaches the API as its alias is reported with the answer of the API", { timeout: 120_000 }, async () => {
  validCookies = new Set([REAL_COOKIE]);
  // A site on this machine: its other hosts get no value of the login, so the API sees the alias of loep.
  const run = runWith([at("app"), at("api")], { local: true });
  const result = await check(run);
  assert.deepEqual(kinds(result), ["alias"], checkLoginNl(result, true));
  const problem = result.problems.find((entry) => entry.kind === "alias")!;
  assert.match(problem.textNl, new RegExp(`naar ${at("api").replace(/[.]/g, "\\.")} als vervanging van loep.*antwoordde met 400`));
  // A permission to send is no part of the site: the hint makes the API one, and then the real token arrives.
  assert.match(problem.doNl, new RegExp(`--also-origin ${at("api")}`));
  assert.ok(received.some((entry) => entry.host === "api" && entry.authorization?.startsWith("Bearer loepsecret")));
  followHints(run, result);
  const after = received.length;
  const again = await check(run);
  assert.equal(again.ok, true, checkLoginNl(again, true));
  assert.ok(received.slice(after).some((entry) => entry.host === "api" && entry.authorization === `Bearer ${REAL_TOKEN}`));
});

test("a session that is replaced at each renewal holds in one window and falls back in a second", { timeout: 120_000 }, async () => {
  validCookies = new Set([REAL_COOKIE]);
  rotate = true;
  try {
    const result = await check(runWith([at("app"), at("api")]));
    assert.deepEqual(kinds(result), ["second-window"], checkLoginNl(result, true));
    assert.match(result.problems[0]!.textNl, /vervangt de inlog bij elke vernieuwing/);
    assert.match(checkLoginNl(result), /✓ goed: De inlog houdt in een nieuw browservenster van loep/);
    assert.match(checkLoginNl(result), /✗ fout: Een tweede venster met dezelfde inlog valt terug op het inlogscherm/);
    // The renewal really went out, and the result says so; the first thing to do is log in again, since every window starts from the stored login.
    assert.match(checkLoginNl(result), /Wel verstuurd onder een leesregel van loep: de inlog \dx vernieuwd/);
    assert.match(result.problems[0]!.doNl, /^log opnieuw in \(loep audit login --run .* --url http:\/\/app\.example\.localhost:\d+\/login --role 'beheerder'\)/);
    assert.doesNotMatch(result.problems[0]!.doNl, /--at-once/);
  } finally {
    rotate = false;
    validCookies = new Set([REAL_COOKIE]);
  }
});

test("a call that no read rule covers is held back, counted as a write of the budget, and nothing is sent or logged", { timeout: 120_000 }, async () => {
  validCookies = new Set([REAL_COOKIE]);
  const run = runWith([at("app"), at("api")], { landing: "/opslaan" });
  const before = received.filter((entry) => entry.path === "/api/concept/save").length;
  const result = await check(run);
  assert.deepEqual(kinds(result), ["budget"], checkLoginNl(result, true));
  assert.match(result.problems[0]!.textNl, /POST .*\/api\/concept\/save \(2x\)/);
  assert.equal(received.filter((entry) => entry.path === "/api/concept/save").length, before, "the save never reached the server");
  assert.equal(existsSync(join(run, WRITES_LOG)), false, "nothing taken from the budget");
  for (const log of ["reads-fixed.jsonl", "reads-refused.jsonl"]) assert.equal(existsSync(join(run, log)), false, `${log} is not written`);
});

test("a stored session that no longer holds falls back in the first window and says to log in again", { timeout: 120_000 }, async () => {
  validCookies = new Set(["iets-anders-dan-de-opgeslagen-waarde"]);
  try {
    const run = runWith([at("app"), at("api")]);
    const result = await check(run);
    assert.ok(kinds(result).includes("fell-back"), checkLoginNl(result, true));
    assert.match(result.problems.find((entry) => entry.kind === "fell-back")!.doNl, new RegExp(`loep audit login --run ${run} --url ${at("app", "/login")} --role 'beheerder'`));
  } finally {
    validCookies = new Set([REAL_COOKIE]);
  }
});

test("before any declaration the API is named for the inventory with the site and a declaration; a beacon of another party only gets a note", () => {
  const seen = [
    { window: 1 as const, method: "POST", origin: "https://api.voorbeeld.nl", path: LIST, fate: "undeclared" as const, dataCall: true as const },
    { window: 1 as const, method: "POST", origin: "https://teller.anders.nl", path: "/collect", fate: "undeclared" as const },
    { window: 1 as const, method: "GET", origin: "https://data.anders.nl", path: "/v1/items", fate: "undeclared" as const, carriesLogin: true as const, dataCall: true as const },
    { window: 1 as const, method: "GET", origin: "https://pixel.anders.nl", path: "/p.gif", fate: "undeclared" as const, carriesLogin: true as const },
  ];
  const mark = { origin: "https://app.voorbeeld.nl", loginUrl: "https://app.voorbeeld.nl/login", role: "beheerder" };
  const problems = problemsOf({ hints: { runDir: "RUN", mark, siteUrl: "https://app.voorbeeld.nl/", permission: null }, declared: [], sites: [mark.origin], pages: [], seen });
  const api = problems.find((problem) => problem.textNl.includes("api.voorbeeld"))!;
  assert.equal(api.blocks, true);
  assert.equal(api.doNl, 'verklaar de testomgeving bij de inventaris: loep audit inventory https://app.voorbeeld.nl/ --out RUN --test-environment https://app.voorbeeld.nl --test-environment https://api.voorbeeld.nl --declared-by "<naam>, <functie>"');
  const beacon = problems.find((problem) => problem.textNl.includes("teller.anders"))!;
  assert.equal(beacon.blocks, false, "a POST without the login to another party is no reason to declare it");
  assert.equal(beacon.doNl, "loep houdt dit tegen; hoort deze host bij de testomgeving, verklaar hem dan");
  const data = problems.find((problem) => problem.textNl.includes("data.anders"))!;
  assert.equal(data.blocks, true, "a fetch with the token to an API of another domain stops the inventory");
  const pixel = problems.find((problem) => problem.textNl.includes("pixel.anders"))!;
  assert.equal(pixel.blocks, false, "a pixel that carries the login is held back, and is no reason to declare its host");
  assert.equal(pixel.doNl, "loep houdt dit tegen; hoort deze host bij de testomgeving, verklaar hem dan");
});

test("a held renewal and Connect read of a run without any declaration block, with the hint for the inventory", { timeout: 120_000 }, async () => {
  validCookies = new Set([REAL_COOKIE]);
  const run = runWith([]);
  const result = await check(run);
  assert.equal(result.ok, false, checkLoginNl(result, true));
  const renewal = result.problems.find((problem) => problem.kind === "undeclared" && problem.textNl.includes("vernieuwt de inlog"))!;
  assert.equal(renewal.blocks, true);
  assert.match(renewal.doNl, /^geef de inventaris toestemming om te versturen: loep audit inventory http:\/\/app\.example\.localhost:\d+\/ --out .* --allow-writes$/);
  assert.ok(result.problems.some((problem) => problem.blocks && problem.textNl.includes(at("api"))), "the API host too");
});

test("a GET with the token to an API of another domain is held and blocks; to a host declared with the site it goes", { timeout: 120_000 }, async () => {
  validCookies = new Set([REAL_COOKIE]);
  const elsewhere = await check(runWith([at("app"), at("api")], { landing: "/elders" }));
  assert.equal(elsewhere.ok, false, checkLoginNl(elsewhere, true));
  assert.ok(elsewhere.problems.some((problem) => problem.blocks && problem.kind === "undeclared" && problem.textNl.includes("data.anders")));
  assert.equal(received.filter((entry) => entry.host === "data" && entry.path === "/v1/items" && entry.method === "GET" && entry.authorization).length, 0, "the token did not leave");
  const declared = `http://data.example.localhost:${port}`;
  const own = await check(runWith([at("app"), at("api"), declared], { landing: "/gegevens" }));
  assert.equal(own.ok, true, checkLoginNl(own, true));
  assert.equal(own.requests.find((entry) => entry.origin === declared && entry.method === "GET")?.status, 200, "the real token arrived");
});

test("a personal link is never opened", { timeout: 120_000 }, async () => {
  validCookies = new Set([REAL_COOKIE]);
  const run = runWith([at("app"), at("api")], { landing: "/post" });
  registerGuarded(run, [{ id: "bevestig", url: at("app", "/mail/bevestig") }]);
  const before = received.filter((entry) => entry.path === "/mail/bevestig").length;
  const result = await check(run);
  assert.equal(received.filter((entry) => entry.path === "/mail/bevestig").length, before);
  assert.equal(result.requests.find((entry) => entry.path === "/mail/bevestig")?.fate, "guarded");
});

test("what is kept of an address masks codes and numbers, and an error of the browser loses its address", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc";
  assert.equal(maskedPath(new URL(`https://x.nl/dossiers/123456789/link/${jwt}/a1b2c3d4e5f6g7h8i9j0k/over`), null), "/dossiers/<nummer>/link/<token>/<code>/over");
  assert.equal(maskedPath(new URL("https://x.nl/app.v1.ItemService/ListItems"), null), "/app.v1.ItemService/ListItems");
  assert.equal(maskedPath(new URL("https://x.nl/gebruikers/iemand@voorbeeld.nl/profiel"), null), "/gebruikers/<e-mail>/profiel");
  assert.equal(maskedPath(new URL("https://x.nl/gebruikers/iemand%40voorbeeld.nl"), null), "/gebruikers/<e-mail>");
  assert.equal(errorWithoutAddressNl(new Error("page.goto: net::ERR_NAME_NOT_RESOLVED at https://app.voorbeeld.nl/x?token=geheim\nCall log")), "net::ERR_NAME_NOT_RESOLVED at <adres>");
});

test("a counter and a pixel of another party that carry a token are held back, and only get a note", { timeout: 120_000 }, async () => {
  validCookies = new Set([REAL_COOKIE]);
  const before = received.length;
  const result = await check(runWith([at("app"), at("api")], { landing: "/teller" }));
  assert.deepEqual(received.slice(before).filter((entry) => entry.host === "rum" || entry.host === "pixel"), [], "nothing reached the other party");
  assert.equal(result.ok, true, checkLoginNl(result, true));
  for (const host of ["rum", "pixel"]) {
    const note = result.problems.find((problem) => problem.textNl.includes(`${host}.anders`))!;
    assert.equal(note.blocks, false, host);
    assert.equal(note.doNl, "loep houdt dit tegen; hoort deze host bij de testomgeving, verklaar hem dan");
  }
  assert.match(checkLoginNl(result), /opmerking: http:\/\/rum\.anders/);
});

/** Whether the survey of another party heard anything since `before`. */
const surveyHeard = (before: number): number => received.slice(before).filter((entry) => entry.path === "/StartSurvey").length;
const SURVEY_RULE = { id: "test-enquete", method: "POST", origin: "http://localhost:PORT", path: "/StartSurvey", reasonNl: "Een enquête van een andere partij." };

test("a fixed read rule sends no token of the login to another party: not in the dry run, not when the login is checked, not in the inventory", { timeout: 300_000 }, async () => {
  validCookies = new Set([REAL_COOKIE]);
  setFixedReads([{ ...SURVEY_RULE, origin: `http://localhost:${port}` } as unknown as FixedRead]);
  try {
    const dry = received.length;
    await check(runWith([at("app"), at("api")], { landing: "/enquete" }));
    assert.equal(surveyHeard(dry), 0, "the dry run");
    const run = runWith([at("app"), at("api")], { landing: "/enquete" });
    setRunLogin(run);
    setRunWrites(null);
    const confirming = received.length;
    await confirmLogin(browser);
    assert.equal(surveyHeard(confirming), 0, "the check whether the login holds");
    const crawl = received.length;
    await inventory({ baseUrl: at("app", "/enquete"), out: run, maxPages: 2 });
    assert.equal(surveyHeard(crawl), 0, "the inventory");
  } finally {
    setFixedReads(null);
    setRunLogin(null);
  }
});

test("a site on this machine with a local permission gets no add-origin hint, but the inventory command that works", { timeout: 120_000 }, async () => {
  validCookies = new Set([REAL_COOKIE]);
  const run = runWith([at("app")], { local: true });
  const result = await check(run);
  const api = result.problems.find((problem) => problem.kind === "undeclared" && problem.textNl.includes(at("api")))!;
  // The API reads with the token of the login, which goes only to the site: the host joins it, and may get the Connect read.
  assert.equal(api.doNl, `laat deze host meedoen als deel van de site (dan komen de pagina's van die host ook in de inventaris en in het rapport): loep audit inventory ${at("app")}/ --out ${run} --also-origin ${at("api")} --allow-writes --test-environment ${at("api")}`);
  assertInventoryWorks(api.doNl);
  followHints(run, result);
  const again = await check(run);
  assert.equal(again.ok, true, checkLoginNl(again, true));
});

/** The words of a command as a shell splits them. */
const wordsOf = (command: string): string[] => (command.slice(command.indexOf("loep ")).match(/"[^"]*"|\S+/g) ?? []).map((word) => word.replace(/^"|"$/g, ""));
const valuesOf = (words: string[], flag: string): string[] => words.flatMap((word, index) => (word === flag ? [words[index + 1]!] : []));

/** Give the flags of a suggested inventory to `decideWrites`, as the command line does, with a name for the placeholder. */
function assertInventoryWorks(hint: string): WritePermission | null {
  const words = wordsOf(hint);
  assert.deepEqual(words.slice(0, 3), ["loep", "audit", "inventory"], hint);
  const declaredBy = valuesOf(words, "--declared-by")[0]?.replace("<naam>, <functie>", "Iemand, beheerder testomgeving");
  const testEnvironment = valuesOf(words, "--test-environment");
  return decideWrites(words[3]!, { allowWrites: words.includes("--allow-writes"), ...(testEnvironment.length > 0 ? { testEnvironment } : {}), ...(declaredBy ? { declaredBy } : {}) });
}

test("every hint to declare a host is a command that works as given", async () => {
  const base = { runDir: "RUN", mark: { origin: "https://app.voorbeeld.nl", loginUrl: "https://app.voorbeeld.nl/login", role: null } };
  const remote = { ...base, siteUrl: "https://app.voorbeeld.nl/start/", permission: null };
  // A site elsewhere without a declaration: the address of the site, the site and the API, and who declares it.
  const login = { login: true, write: false };
  const write = { login: false, write: true };
  const first = declareNl(remote, "https://api.voorbeeld.nl", login);
  assert.match(first, /loep audit inventory https:\/\/app\.voorbeeld\.nl\/start\/ --out RUN/);
  assert.deepEqual(writeOriginsOf(assertInventoryWorks(first)!), ["https://app.voorbeeld.nl", "https://api.voorbeeld.nl"]);
  assertInventoryWorks(declareNl(remote, "https://app.voorbeeld.nl", write));
  // A site on this machine: --allow-writes, a second address on this machine next to it, and a remote one with a declaration.
  const local = { runDir: "RUN", mark: { origin: "http://app.localhost:8080", loginUrl: "http://app.localhost:8080/login", role: null }, siteUrl: "http://app.localhost:8080/", permission: null };
  assertInventoryWorks(declareNl(local, "http://app.localhost:8080", write));
  assertInventoryWorks(declareNl(local, "http://api.localhost:8081", write));
  // A second address on this machine that needs the values of the login joins the site: an origin of the site gets them.
  const joined = declareNl(local, "http://api.localhost:8081", { login: true, write: true });
  assert.deepEqual(originsOfRun(wordsOf(joined)[3]!, valuesOf(wordsOf(joined), "--also-origin")), ["http://app.localhost:8080", "http://api.localhost:8081"]);
  assertInventoryWorks(joined);
  // A host elsewhere never gets the values of the login of a site on this machine: no command pretends it would.
  const elsewhere = declareNl(local, "https://data.voorbeeld.nl", login);
  assert.doesNotMatch(elsewhere, /loep audit/);
  assert.match(elsewhere, /kan dit hier niet/);
  const remoteNext = declareNl(local, "https://chat.voorbeeld.nl", write);
  assert.match(remoteNext, /--declared-by "<naam>, <functie>"/);
  assertInventoryWorks(remoteNext);
  // A name under .test is local but no address of this machine: no command, since none would work.
  const named = declareNl(local, "http://api.app.test", write);
  assert.doesNotMatch(named, /loep audit/);
  assert.throws(() => decideWrites("http://app.localhost:8080/", { allowWrites: true, testEnvironment: ["http://api.app.test"] }), "and indeed it would not");
  // A local origin next to a site elsewhere cannot be declared at all.
  assert.doesNotMatch(declareNl(remote, "http://localhost:3000", login), /loep audit/);
  // A run with a declaration adds to it; with more than one, --origin says to which.
  const run = mkdtempSync(join(tmpdir(), "loep-check-login-hint-"));
  try {
    const declared = (origin: string) => ({ origin, local: false, declaredBy: { name: "Iemand", role: "beheerder" }, declaredAt: new Date().toISOString(), maxWrites: 5 });
    for (const permission of [declared("https://app.voorbeeld.nl"), { ...declared("https://app.voorbeeld.nl"), alsoGrants: [declared("https://chat.anders.nl")] }] as WritePermission[]) {
      writeFileSync(join(run, "manifest.json"), JSON.stringify({ steps: [], login: { ...base.mark, landingUrl: "https://app.voorbeeld.nl/", loggedInAt: "2026-12-03T10:00:00Z" }, writes: permission }));
      const hint = declareNl({ ...remote, runDir: run, permission }, "https://api.voorbeeld.nl", login);
      const words = wordsOf(hint);
      assert.deepEqual(words.slice(0, 3), ["loep", "audit", "writes"], hint);
      assert.equal(valuesOf(words, "--origin")[0], permission.alsoGrants ? "https://app.voorbeeld.nl" : undefined);
      const typed: Terminal = { interactive: true, ask: async () => "https://api.voorbeeld.nl" };
      const extended = await extendDeclaration(run, valuesOf(words, "--add-origin"), valuesOf(words, "--declared-by")[0]!.replace("<naam>, <functie>", "Iemand, beheerder"), typed, valuesOf(words, "--origin")[0]);
      assert.ok(writeOriginsOf(extended).includes("https://api.voorbeeld.nl"));
    }
    // A local permission only: no --add-origin, which refuses a run without a declaration.
    const onlyLocal = { origin: "http://app.localhost:8080", local: true, declaredBy: null, declaredAt: "", maxWrites: 5 } as WritePermission;
    assert.doesNotMatch(declareNl({ ...local, permission: onlyLocal }, "http://api.localhost:8081", write), /--add-origin/);
    // One declaration, without the site of the login: a write goes there with --origin, and says the login values do not.
    const other = declared("https://chat.anders.nl") as WritePermission;
    writeFileSync(join(run, "manifest.json"), JSON.stringify({ steps: [], login: { ...base.mark, landingUrl: "https://app.voorbeeld.nl/", loggedInAt: "2026-12-03T10:00:00Z" }, writes: other }));
    const writeOnly = declareNl({ ...remote, runDir: run, permission: other }, "https://api.voorbeeld.nl", write);
    assert.equal(valuesOf(wordsOf(writeOnly), "--origin")[0], "https://chat.anders.nl");
    assert.match(writeOnly, /waarden van de inlog gaan daar niet heen/);
    const typed: Terminal = { interactive: true, ask: async () => "https://api.voorbeeld.nl" };
    assert.ok(writeOriginsOf(await extendDeclaration(run, ["https://api.voorbeeld.nl"], "Iemand, beheerder", typed, "https://chat.anders.nl")).includes("https://api.voorbeeld.nl"));
    // With the login values the declaration cannot be extended: the hint declares anew, with the site of the login in it.
    const anew = declareNl({ ...remote, runDir: run, permission: other }, "https://api.voorbeeld.nl", login);
    assert.doesNotMatch(anew, /--add-origin/);
    assert.deepEqual(writeOriginsOf(assertInventoryWorks(anew)!), ["https://app.voorbeeld.nl", "https://api.voorbeeld.nl"]);
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("a site elsewhere without a declared test environment opens nothing, blocks, and says how to declare it", async () => {
  const run = join(scratch, `run-${++runs}`);
  mkdirSync(run, { recursive: true });
  const mark = { origin: "https://app.voorbeeld.nl", loginUrl: "https://app.voorbeeld.nl/login", landingUrl: "https://app.voorbeeld.nl/overzicht", role: "beheerder", loggedInAt: new Date().toISOString() };
  writeFileSync(join(run, LOGIN_SESSION_FILE), JSON.stringify({ schema: "loep/login-session/1", ...mark, storageState: { cookies: [{ name: "sessie", value: REAL_COOKIE, domain: "app.voorbeeld.nl", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" }], origins: [] } }));
  writeFileSync(join(run, "manifest.json"), JSON.stringify({ steps: [], login: mark }));
  const result = await check(run);
  assert.equal(result.ok, false);
  assert.deepEqual(result.pages, []);
  assert.doesNotMatch(checkLoginNl(result), /Niets houdt de inventaris tegen/);
  assertInventoryWorks(result.problems[0]!.doNl);
});

test("what went without a rule is not called a rule of the site model", () => {
  const line = sentNl([{ window: 1, method: "POST", origin: "https://x.nl", path: "/cdn-cgi/challenge", fate: "read-rule" }], 0);
  assert.doesNotMatch(line, /sitemodel/);
  assert.match(line, /zonder leesregel/);
});

/** A run of the app on this machine with the data host in a grant of its own: local, or (as nothing should) declared. */
function runWithDataGrant(dataLocal: boolean): string {
  const run = runWith([at("app")], { local: true, landing: "/gegevens" });
  const path = join(run, "manifest.json");
  const manifest = JSON.parse(readFileSync(path, "utf8")) as { writes: WritePermission };
  manifest.writes.alsoGrants = [{ origin: at("data"), local: dataLocal, declaredBy: dataLocal ? null : { name: "Iemand", role: "beheerder" }, declaredAt: new Date().toISOString(), maxWrites: 5, spacingSeconds: 0 } as WritePermission];
  writeFileSync(path, JSON.stringify(manifest));
  return run;
}

/** Do what the blocking hints say, all in one inventory command, as a person would: its origins and its permission. */
function followHints(run: string, result: CheckLoginResult): void {
  const hints = result.problems.filter((problem) => problem.blocks).map((problem) => problem.doNl);
  for (const hint of hints) assert.match(hint, /loep audit inventory /, hint);
  const words = hints.flatMap(wordsOf);
  const siteUrl = wordsOf(hints[0]!)[3]!;
  const origins = originsOfRun(siteUrl, valuesOf(words, "--also-origin"));
  const testEnvironment = [...new Set(valuesOf(words, "--test-environment"))];
  const permission = decideWrites(siteUrl, { allowWrites: words.includes("--allow-writes"), ...(testEnvironment.length > 0 ? { testEnvironment } : {}) });
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: siteUrl, origin: origins[0], origins, pages: [] }));
  const manifest = JSON.parse(readFileSync(join(run, "manifest.json"), "utf8")) as Record<string, unknown>;
  writeFileSync(join(run, "manifest.json"), JSON.stringify({ ...manifest, writes: permission }));
}

for (const dataLocal of [true, false]) {
  test(`a site on this machine whose data host has a ${dataLocal ? "local" : "declared"} grant gets a hint that fixes it: the host joins the site`, { timeout: 180_000 }, async () => {
    validCookies = new Set([REAL_COOKIE]);
    const run = runWithDataGrant(dataLocal);
    const before = received.length;
    const result = await check(run);
    assert.ok(!received.slice(before).some((entry) => entry.host === "data" && entry.authorization === `Bearer ${REAL_TOKEN}`), "no real token yet");
    const data = result.problems.find((problem) => problem.blocks && problem.textNl.includes(at("data")))!;
    assert.ok(data, checkLoginNl(result));
    assert.match(data.doNl, new RegExp(`--also-origin ${at("data")}`));
    followHints(run, result);
    const after = received.length;
    const again = await check(run);
    assert.equal(again.ok, true, checkLoginNl(again, true));
    assert.ok(received.slice(after).some((entry) => entry.host === "data" && entry.authorization === `Bearer ${REAL_TOKEN}`), "the data host got the token");
  });
}

test("a first inventory opens every origin of the site with the login, not only the origin of the login", { timeout: 120_000 }, async () => {
  validCookies = new Set([REAL_COOKIE]);
  const run = join(scratch, `run-${++runs}`);
  mkdirSync(run, { recursive: true });
  const mijn = at("mijn");
  const mark = { origin: mijn, loginUrl: `${mijn}/login`, landingUrl: `${mijn}/overzicht`, role: "beheerder", loggedInAt: new Date().toISOString() };
  writeFileSync(join(run, LOGIN_SESSION_FILE), JSON.stringify({ schema: "loep/login-session/1", ...mark, storageState: { cookies: [{ name: "sessie", value: REAL_COOKIE, domain: ".example.localhost", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }], origins: [] } }));
  const permission: WritePermission = { origin: mijn, alsoOrigins: [at("www")], local: true, declaredBy: null, declaredAt: new Date().toISOString(), maxWrites: 5, spacingSeconds: 0 };
  writeFileSync(join(run, "manifest.json"), JSON.stringify({ steps: [], login: mark, writes: permission }));
  try {
    // As the command line does: the permission, then the login.
    setRunWrites(writeAccess(run, permission, "inventory"));
    setRunLogin(run, { writes: permission });
    const before = received.length;
    const result = await inventory({ baseUrl: `${mijn}/overzicht`, out: run, maxPages: 2, alsoOrigins: [at("www")], fixedUrls: [`${mijn}/overzicht`, at("www", "/overzicht")] });
    assert.ok(received.slice(before).some((entry) => entry.host === "www" && entry.path === "/overzicht"), "the site was asked");
    assert.ok(result.pages.some((page) => new URL(page.url).host.startsWith("www.") && !/\/login$/.test(page.url)), JSON.stringify(result.pages.map((page) => page.url)));
  } finally {
    setRunWrites(null);
    setRunLogin(null);
  }
});

test("a fixed read on the site of a run without a login is not counted as leaving the site", { timeout: 120_000 }, async () => {
  const run = join(scratch, `run-${++runs}`);
  mkdirSync(run, { recursive: true });
  const site = `http://localhost:${port}`;
  const permission = decideWrites(`${site}/eigen`, { allowWrites: true })!;
  writeFileSync(join(run, "manifest.json"), JSON.stringify({ steps: [], writes: permission }));
  setFixedReads([{ ...SURVEY_RULE, origin: site } as unknown as FixedRead]);
  setRunWrites(writeAccess(run, permission, "inventory"));
  try {
    const before = received.length;
    await inventory({ baseUrl: `${site}/eigen`, out: run, maxPages: 1, fixedUrls: [`${site}/eigen`] });
    assert.ok(surveyHeard(before) > 0, "the survey on the site itself was asked");
  } finally {
    setFixedReads(null);
    setRunWrites(null);
  }
});

test("a run without a login is a problem that blocks, not a dry run that failed", async () => {
  const run = join(scratch, `run-${++runs}`);
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, "manifest.json"), JSON.stringify({ steps: [] }));
  await assert.rejects(check(run), NoLoginError);
});

test("a role is one word for the shell: nothing in it expands", () => {
  for (const role of ["beheerder", "it's $HOME `id` $(id) \"x\"", "'"]) {
    const echoed = execFileSync("sh", ["-c", `printf %s ${shellQuoted(role)}`], { encoding: "utf8" });
    assert.equal(echoed, role);
  }
});

test("the list says what was checked of the hosts, and a held request with a cookie may be needed", () => {
  const hints = { runDir: "RUN", mark: { origin: "https://app.voorbeeld.nl", loginUrl: "https://app.voorbeeld.nl/login", role: null }, siteUrl: "https://app.voorbeeld.nl/", permission: null };
  const problems = problemsOf({ hints, declared: [], sites: ["https://app.voorbeeld.nl"], pages: [], seen: [{ window: 1, method: "GET", origin: "https://chat.anders.nl", path: "/sessie", fate: "undeclared", credentials: true }] });
  const note = problems.find((problem) => problem.kind === "held-elsewhere")!;
  assert.equal(note.blocks, false);
  assert.match(note.textNl, /misschien heeft de app het antwoord nodig/);
});

test("before an inventory, a site in the backlog on another origin than the login is a further origin, and the hint passes the start check of the inventory", { timeout: 120_000 }, async () => {
  // Elsewhere: the declaration at the inventory starts on the origin of the login, with the site of the backlog next to it.
  const remoteMark = { origin: "https://mijn.voorbeeld.nl", loginUrl: "https://mijn.voorbeeld.nl/login", role: null };
  const remote = { runDir: "RUN", mark: remoteMark, ...inventoryStartOf("RUN", remoteMark, "https://www.voorbeeld.nl/start"), permission: null };
  assert.deepEqual(remote, { runDir: "RUN", mark: remoteMark, siteUrl: "https://mijn.voorbeeld.nl/", alsoOrigins: ["https://www.voorbeeld.nl"], permission: null });
  const declared = declareNl(remote, "https://api.voorbeeld.nl", { login: true, write: false });
  const words = wordsOf(declared);
  assert.equal(originsOfRun(words[3]!, valuesOf(words, "--also-origin"))[0], remoteMark.origin, "the inventory starts on the origin of the login");
  assert.deepEqual(valuesOf(words, "--also-origin"), ["https://www.voorbeeld.nl"]);
  assertInventoryWorks(declared);
  // On this machine: the hint as given, run as the inventory, passes its own start check and opens the site of the backlog with the login.
  validCookies = new Set([REAL_COOKIE]);
  const run = join(scratch, `run-${++runs}`);
  mkdirSync(run, { recursive: true });
  const mijn = at("mijn");
  const mark = { origin: mijn, loginUrl: `${mijn}/login`, landingUrl: `${mijn}/overzicht`, role: "beheerder", loggedInAt: new Date().toISOString() };
  writeFileSync(join(run, LOGIN_SESSION_FILE), JSON.stringify({ schema: "loep/login-session/1", ...mark, storageState: { cookies: [{ name: "sessie", value: REAL_COOKIE, domain: ".example.localhost", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }], origins: [] } }));
  writeFileSync(join(run, "manifest.json"), JSON.stringify({ steps: [], login: mark }));
  const hint = declareNl({ runDir: run, mark, ...inventoryStartOf(run, mark, at("www", "/start")), permission: null }, mijn, { login: false, write: true });
  const typed = wordsOf(hint);
  assert.deepEqual(valuesOf(typed, "--also-origin"), [at("www")], hint);
  const permission = assertInventoryWorks(hint)!;
  try {
    setRunWrites(writeAccess(run, permission, "inventory"));
    setRunLogin(run, { writes: permission });
    const before = received.length;
    await inventory({ baseUrl: typed[3]!, out: run, maxPages: 2, alsoOrigins: valuesOf(typed, "--also-origin"), fixedUrls: [`${mijn}/overzicht`, at("www", "/overzicht")] });
    assert.ok(received.slice(before).some((entry) => entry.host === "www" && entry.path === "/overzicht"));
  } finally {
    setRunWrites(null);
    setRunLogin(null);
  }
});

test("an announcement adds to the others and takes back only its own", () => {
  const run = mkdtempSync(join(tmpdir(), "loep-announce-"));
  try {
    const first = announceSiteOrigins(run, ["https://a.nl", "https://b.nl"]);
    const second = announceSiteOrigins(run, ["https://b.nl", "https://c.nl"]);
    assert.deepEqual(siteOriginsOfRun(run).sort(), ["https://a.nl", "https://b.nl", "https://c.nl"]);
    second();
    second();
    assert.deepEqual(siteOriginsOfRun(run).sort(), ["https://a.nl", "https://b.nl"]);
    first();
    assert.deepEqual(siteOriginsOfRun(run), []);
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("a dry run that ends takes back what it announced, and leaves what the inventory announced", { timeout: 120_000 }, async () => {
  validCookies = new Set([REAL_COOKIE]);
  const run = runWith([at("app"), at("api")]);
  const forget = announceSiteOrigins(run, [at("www")]);
  try {
    await check(run);
    assert.deepEqual(siteOriginsOfRun(run), [at("www")]);
  } finally {
    forget();
  }
  assert.deepEqual(siteOriginsOfRun(run), []);
});
