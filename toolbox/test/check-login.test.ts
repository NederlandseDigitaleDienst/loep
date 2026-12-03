import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { launchBrowser } from "../src/browser/session.ts";
import { checkLogin, checkLoginNl, errorWithoutAddressNl, maskedPath, problemsOf, type CheckLoginResult } from "../src/commands/check-login.ts";
import { LOGIN_SESSION_FILE, setRunLogin, type LoginSession } from "../src/lib/login.ts";
import { setRunReads } from "../src/lib/reads.ts";
import { registerGuarded } from "../src/lib/secrets.ts";
import { setRunWrites, WRITES_LOG, type WritePermission } from "../src/lib/writes.ts";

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

/** The script of the app: get the data with the token from localStorage, then renew the session, and on /opslaan save a draft. */
const appScript = (): string => `<script>
  const token = localStorage.getItem("token");
  fetch(${JSON.stringify(at("api", LIST))}, { method: "POST", headers: { "content-type": "application/json", "connect-protocol-version": "1", authorization: "Bearer " + token }, body: "{}" })
    .then((answer) => { document.querySelector("main").dataset.items = String(answer.status); }, () => undefined);
  fetch("/auth/refresh", { method: "POST", credentials: "include" }).catch(() => undefined);
  if (location.pathname === "/opslaan") fetch("/api/concept/save", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => undefined);
  // An API that is read with GET and the token, on a host of the test environment or of another domain.
  if (location.pathname === "/gegevens") fetch(${JSON.stringify(`http://data.example.localhost:PORT/v1/items`)}.replace("PORT", location.port), { headers: { authorization: "Bearer " + token } }).catch(() => undefined);
  if (location.pathname === "/elders") fetch(${JSON.stringify(`http://data.anders.localhost:PORT/v1/items`)}.replace("PORT", location.port), { headers: { authorization: "Bearer " + token } }).catch(() => undefined);
  if (location.pathname === "/post") fetch("/mail/bevestig").catch(() => undefined);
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
  assert.equal(problem.doNl, `verklaar deze host erbij: loep audit writes --run ${run} --add-origin ${at("api")} --declared-by "<naam>, <functie>"`);
  assert.equal(received.filter((entry) => entry.host === "api" && entry.method === "POST").length, before, "nothing reached the undeclared API");
  assert.match(checkLoginNl(result), /✗ fout: De app heeft een origin nodig die geen verklaarde testomgeving is/);
});

test("a value of the login that reaches the API as its alias is reported with the answer of the API", { timeout: 120_000 }, async () => {
  validCookies = new Set([REAL_COOKIE]);
  // A site on this machine: its other hosts get no value of the login, so the API sees the alias of loep.
  const run = runWith([at("app"), at("api")], { local: true });
  const result = await check(run);
  assert.deepEqual(kinds(result), ["alias"], checkLoginNl(result, true));
  const problem = result.problems.find((entry) => entry.kind === "alias")!;
  assert.match(problem.textNl, new RegExp(`naar ${at("api").replace(/[.]/g, "\\.")} als vervanging van loep.*antwoordde met 400`));
  assert.match(problem.doNl, /^dit is een fout in loep, niet in jouw invoer\. Meld het op https:\/\/github\.com\/NederlandseDigitaleDienst\/loep\/issues/, "a declared host that gets the alias is a fault of loep");
  assert.ok(received.some((entry) => entry.host === "api" && entry.authorization?.startsWith("Bearer loepsecret")));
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
    assert.match(result.problems[0]!.doNl, /^log opnieuw in \(loep audit login --run .* --url http:\/\/app\.example\.localhost:\d+\/login\)/);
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
    assert.match(result.problems.find((entry) => entry.kind === "fell-back")!.doNl, new RegExp(`loep audit login --run ${run} --url ${at("app", "/login")}`));
  } finally {
    validCookies = new Set([REAL_COOKIE]);
  }
});

test("before any declaration the API is named for the inventory with the site and a declaration; a beacon of another party only gets a note", () => {
  const seen = [
    { window: 1 as const, method: "POST", origin: "https://api.voorbeeld.nl", path: LIST, fate: "undeclared" as const, dataCall: true as const },
    { window: 1 as const, method: "POST", origin: "https://teller.anders.nl", path: "/collect", fate: "undeclared" as const },
    { window: 1 as const, method: "GET", origin: "https://data.anders.nl", path: "/v1/items", fate: "undeclared" as const, carriesLogin: true as const },
  ];
  const mark = { origin: "https://app.voorbeeld.nl", loginUrl: "https://app.voorbeeld.nl/login" };
  const problems = problemsOf("RUN", { mark, declared: [], sites: [mark.origin], pages: [], seen });
  const api = problems.find((problem) => problem.textNl.includes("api.voorbeeld"))!;
  assert.equal(api.blocks, true);
  assert.equal(api.doNl, 'verklaar de testomgeving bij de inventaris: loep audit inventory https://app.voorbeeld.nl/ --out RUN --test-environment https://app.voorbeeld.nl --test-environment https://api.voorbeeld.nl --declared-by "<naam>, <functie>"');
  const beacon = problems.find((problem) => problem.textNl.includes("teller.anders"))!;
  assert.equal(beacon.blocks, false, "a POST without the login to another party is no reason to declare it");
  assert.equal(beacon.doNl, "loep houdt dit tegen; hoort deze host bij de testomgeving, verklaar hem dan");
  const data = problems.find((problem) => problem.textNl.includes("data.anders"))!;
  assert.equal(data.blocks, true, "a GET with the token to an API of another domain stops the inventory");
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
  assert.equal(errorWithoutAddressNl(new Error("page.goto: net::ERR_NAME_NOT_RESOLVED at https://app.voorbeeld.nl/x?token=geheim\nCall log")), "net::ERR_NAME_NOT_RESOLVED at <adres>");
});
