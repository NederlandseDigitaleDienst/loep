import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, newContext } from "../src/browser/session.ts";
import { environmentReadFor, inTestEnvironment, readsByName, REFRESH_MAX_BODY_BYTES, type EnvironmentRequest } from "../src/lib/environment-reads.ts";
import { LOGIN_SESSION_FILE } from "../src/lib/login.ts";
import { fixedReadsLog, fixedReadsOfSweep, fixedReadsUsed, READS_FIXED_LOG, readsAllowedNl, setRunReads, type FixedReadPassed } from "../src/lib/reads.ts";
import { guardContext, type Guard, type Scope } from "../src/session/safety.ts";
import { decideWrites, setRunWrites, writeAccess, writeOriginsOf, WRITES_LOG, type WritePermission } from "../src/lib/writes.ts";

// A single-page app on a test environment reads all its data with Connect calls (POST) to an API on a host of its own, and
// renews its short login with a POST to /refresh. Each of those origins is declared; a host that was not declared gets nothing,
// a method that changes something goes as a write through the budget, and without a test environment nothing passes.

const rpc = (method: string, url: string, contentType = "application/json"): EnvironmentRequest => ({ method, url, headers: { "content-type": contentType, "connect-protocol-version": "1" }, bodyBytes: 2 });
// The person who declares the test environment names the app, its API and its login service, each with --test-environment.
const DECLARED = { origins: ["https://console.example.nl", "https://organization-api.example.nl", "https://authn.example.nl", "https://api.example.nl"], loggedIn: false };

test("a method name reads only with a verb that asks and no word that changes something or joins a second action", () => {
  for (const name of ["QueryLogs", "StreamClusterWorkloadMetrics", "WatchEvents", "SearchUsers", "CountItems", "DescribeCluster"]) assert.equal(readsByName(name), true, name);
  for (const name of ["Querying", "StreamAndDelete", "WatchOrCreate", "Queryable"]) assert.equal(readsByName(name), false, name);
  for (const name of ["ListClusters", "GetOrganization", "GetUserInfo", "GetClusterWorkloadMetrics", "ListPlugins", "ListCategories", "GetSettings", "List", "Get", "ListRunningJobs"]) assert.equal(readsByName(name), true, name);
  for (const name of ["CreateCluster", "UpdateOrganization", "DeleteCluster", "GetOrCreateUser", "ListAndDeleteClusters", "GetInstallToken", "Getaway", "Listen", "InstallPlugin", "SetName", "ResetPassword", "GetAndLockItem", "ListOrCreateClusters", "GetThenPurge", "GetTokenAndRefresh", "ListMessagesAck", "GetRenewToken", "GetOrInit", "ListClose", "GetTrackEvents", "GetVerificationCode", "GetLoginCode", "GetNextTask", "GetMagicLink", "GetOtp", "ListSmsPin"]) assert.equal(readsByName(name), false, name);
});

test("the test environment is only the declared origins: no sibling, no www, no other scheme or port", () => {
  assert.equal(inTestEnvironment("https://organization-api.example.nl/x", DECLARED.origins), true);
  assert.equal(inTestEnvironment("https://authn.example.nl/refresh", DECLARED.origins), true);
  assert.equal(inTestEnvironment("https://other-api.example.nl/x", DECLARED.origins), false, "a sibling that was not declared");
  assert.equal(inTestEnvironment("https://www.console.example.nl/x", DECLARED.origins), false);
  assert.equal(inTestEnvironment("https://www.example.nl/x", DECLARED.origins), false);
  assert.equal(inTestEnvironment("https://example.nl/x", DECLARED.origins), false);
  assert.equal(inTestEnvironment("http://api.example.nl/x", DECLARED.origins), false, "another scheme is another origin");
  assert.equal(inTestEnvironment("https://api.example.nl:8443/x", DECLARED.origins), false, "another port too");
});

test("inventory takes a declared origin that is not the site, such as a separate API host", () => {
  const permission = decideWrites("https://console.example.nl/", { testEnvironment: ["https://console.example.nl", "https://organization-api.example.nl", "https://authn.example.nl"], declaredBy: "Iemand, beheerder testomgeving" });
  assert.deepEqual(writeOriginsOf(permission!), ["https://console.example.nl", "https://organization-api.example.nl", "https://authn.example.nl"]);
});

test("a Connect read on the test environment is covered; a write, another content type, another path or a live site is not", () => {
  const read = (request: EnvironmentRequest, environment: typeof DECLARED | null = DECLARED) => environmentReadFor(request, environment)?.id ?? null;
  assert.equal(read(rpc("POST", "https://organization-api.example.nl/organization.v1.ClusterService/ListClusters")), "connect-rpc-read");
  assert.equal(read(rpc("POST", "https://organization-api.example.nl/organization.v1.ClusterService/ListClusters", "application/proto")), "connect-rpc-read");
  assert.equal(read(rpc("POST", "https://authn.example.nl/authn.v1.AuthnService/GetUserInfo", "application/json; charset=utf-8")), "connect-rpc-read");
  assert.equal(read(rpc("POST", "https://api.example.nl/catalog.v1beta1.CatalogService/ListCategories", "application/connect+proto")), "connect-rpc-read");
  assert.equal(read(rpc("POST", "https://api.example.nl/acme.catalog.v2alpha3.CatalogService/GetItem")), "connect-rpc-read");
  assert.equal(read({ method: "OPTIONS", url: "https://organization-api.example.nl/organization.v1.ClusterService/ListClusters", headers: { "access-control-request-method": "POST" }, bodyBytes: 0 }), "connect-rpc-read", "the preflight of the read");
  assert.equal(read(rpc("POST", "https://organization-api.example.nl/organization.v1.ClusterService/CreateCluster")), null);
  assert.equal(read({ method: "OPTIONS", url: "https://organization-api.example.nl/organization.v1.ClusterService/CreateCluster", headers: { "access-control-request-method": "POST" }, bodyBytes: 0 }), null);
  assert.equal(read(rpc("POST", "https://organization-api.example.nl/organization.v1.ClusterService/ListClusters", "application/x-www-form-urlencoded")), null, "a form is no Connect call");
  assert.equal(read(rpc("POST", "https://organization-api.example.nl/organization.ClusterService/ListClusters")), null, "a package without a version");
  assert.equal(read(rpc("POST", "https://organization-api.example.nl/api/organization.v1.ClusterService/ListClusters")), null, "a path with a prefix");
  assert.equal(read(rpc("PUT", "https://organization-api.example.nl/organization.v1.ClusterService/ListClusters")), null);
  assert.equal(read(rpc("POST", "https://api.example.com/organization.v1.ClusterService/ListClusters")), null, "outside the test environment");
  assert.equal(read(rpc("POST", "https://other-api.example.nl/organization.v1.ClusterService/ListClusters")), null, "a sibling that was not declared");
  assert.equal(read(rpc("POST", "https://organization-api.example.nl/organization.v1.ClusterService/ListClusters", "multipart/form-data; boundary=x")), null, "a form to an RPC path");
  assert.equal(read(rpc("POST", "https://organization-api.example.nl/organization.v1.ClusterService/ListClusters"), null), null, "a run without a test environment");
  assert.equal(read(rpc("POST", "https://organization-api.example.nl/organization.v1.ClusterService/ListClusters"), { origins: [], loggedIn: true }), null);
});

test("a refresh of the login is covered only in a run with a login, with a small body, on the test environment", () => {
  const refresh = (url: string, bodyBytes: number | null = 2, contentType = "application/json"): EnvironmentRequest => ({ method: "POST", url, headers: { "content-type": contentType }, bodyBytes });
  const loggedIn = { ...DECLARED, loggedIn: true };
  for (const path of ["/refresh", "/auth/token/refresh"]) assert.equal(environmentReadFor(refresh(`https://authn.example.nl${path}`), loggedIn)?.id, "login-refresh", path);
  assert.equal(environmentReadFor(refresh("https://authn.example.nl/refresh"), DECLARED), null, "without a login there is no session to renew");
  assert.equal(environmentReadFor(refresh("https://authn.example.nl/refresh", REFRESH_MAX_BODY_BYTES + 1), loggedIn), null, "a large body is no refresh");
  assert.equal(environmentReadFor(refresh("https://authn.example.com/refresh"), loggedIn), null);
  assert.equal(environmentReadFor(refresh("https://authn.example.nl/refresh/now"), loggedIn), null);
  assert.equal(environmentReadFor(refresh("https://authn.example.nl/refresh-token"), loggedIn), null);
  assert.equal(environmentReadFor(refresh("https://api.example.nl/api/keys/42/refresh"), loggedIn), null, "a refresh of something else than the login");
  assert.equal(environmentReadFor(refresh("https://console.example.nl/refresh"), loggedIn), null, "a host and path that do not name the login");
  assert.equal(environmentReadFor(refresh("https://console.example.nl/auth/refresh"), loggedIn)?.id, "login-refresh");
  assert.equal(environmentReadFor(refresh("https://api.example.nl/oauth2/token/refresh"), loggedIn)?.id, "login-refresh");
  assert.equal(environmentReadFor(refresh("https://api.example.nl/v1/session/refresh"), loggedIn)?.id, "login-refresh");
  assert.equal(environmentReadFor(refresh("https://www.authn.example.nl/refresh"), loggedIn), null, "a host next to a declared one");
  assert.equal(environmentReadFor(refresh("https://authn.example.nl/refresh", 20, "application/x-www-form-urlencoded"), loggedIn), null, "a form");
  assert.equal(environmentReadFor(refresh("https://authn.example.nl/refresh", 20, "multipart/form-data; boundary=x"), loggedIn), null, "a form with parts");
  assert.equal(environmentReadFor(refresh("https://authn.example.nl/refresh", null), loggedIn), null, "a body loep cannot read, with a content type");
  assert.equal(environmentReadFor({ method: "POST", url: "https://authn.example.nl/refresh", headers: {}, bodyBytes: null }, loggedIn)?.id, "login-refresh", "no body and no content type: a refresh with only its cookie");
  assert.equal(environmentReadFor(refresh("https://authn.example.nl/refresh", 0, ""), loggedIn)?.id, "login-refresh", "an empty body that loep can read");
});

test("the report names a rule of the test environment that let something through, in its own part", () => {
  const used = fixedReadsUsed([{ reads: [{ rule: "connect-rpc-read", fixed: true }] }], []);
  assert.equal(used.length, 0, "only rules that are given count");
  const named = fixedReadsUsed([{ reads: [{ rule: "connect-rpc-read", fixed: true }, { rule: "login-refresh", fixed: true }] }]);
  assert.deepEqual(named.map((rule) => rule.id), ["connect-rpc-read", "login-refresh"]);
  const sentence = readsAllowedNl(named.map((rule) => ({ method: rule.method, origin: rule.origin, path: rule.path, reasonNl: rule.reasonNl, fixed: true as const, testEnvironment: true as const })));
  assert.match(sentence ?? "", /^2 vaste leesregels van loep voor de testomgeving lieten verzoeken door/);
  assert.doesNotMatch(sentence ?? "", /ingesloten speler/);
  assert.doesNotMatch(sentence ?? "", /\u2014/);
});

// ---- In a browser --------------------------------------------------------------------------------------------------

let server: Server;
let port: number;
const received: { host: string; method: string; path: string }[] = [];
let run: string;
let browser: Browser;

const APP = `<!doctype html><html lang="nl"><title>App</title><body><main>App</main></body></html>`;

before(async () => {
  server = createServer((request, response) => {
    const host = (request.headers.host ?? "").split(":")[0]!;
    received.push({ host, method: request.method ?? "", path: request.url ?? "" });
    const cors = { "access-control-allow-origin": request.headers.origin ?? "*", "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type, connect-protocol-version", "access-control-allow-methods": "POST" };
    if (request.method === "OPTIONS") return void response.writeHead(204, cors).end();
    if (request.method === "POST") return void request.resume().on("end", () => response.writeHead(200, { ...cors, "content-type": "application/json" }).end("{}"));
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(APP);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  run = mkdtempSync(join(tmpdir(), "loep-environment-reads-"));
  browser = await launchBrowser();
});

after(async () => {
  setRunReads([], undefined, null);
  await browser?.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(run, { recursive: true, force: true });
});

// Chromium takes every name under .localhost for this machine. The app, its API and its login service are each declared; a sibling of them is not.
const at = (host: string, path = ""): string => `http://${host}.localhost:${port}${path}`;
const CONSOLE = "console.example";
const API = "organization-api.example";
const SIBLING = "other-api.example";
const AUTHN = "authn.example";
const LIST = "/organization.v1.ClusterService/ListClusters";
const CREATE = "/organization.v1.ClusterService/CreateCluster";

// No pause and a large budget: a request the rules leave alone goes on as a write, so only the rule can make it a read.
const permission = (): WritePermission => ({ origin: at(CONSOLE), alsoOrigins: [at(API), at(AUTHN)], local: true, declaredBy: null, declaredAt: new Date().toISOString(), maxWrites: 1000, spacingSeconds: 0 });
const arrived = (host: string, method: string, path: string): number => received.filter((entry) => entry.host === `${host}.localhost` && entry.method === method && entry.path === path).length;
const lines = (path: string): Record<string, unknown>[] => (existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>) : []);
/** How often an address went as a write, through the budget, and how often a rule of the test environment let it through as a read. */
const asWrite = (dir: string, path: string): number => lines(join(dir, WRITES_LOG)).filter((entry) => entry.path === path).length;
const asRead = (dir: string, url: string): number => lines(join(dir, READS_FIXED_LOG)).filter((entry) => entry.address === url).length;

/** Fetch as connect-web does: POST with JSON and the header of the protocol, with the cookies of the site. Whether an answer came back. */
const connect = (page: Page, url: string): Promise<boolean> =>
  page.evaluate((to) => fetch(to, { method: "POST", credentials: "include", headers: { "content-type": "application/json", "connect-protocol-version": "1" }, body: "{}" }).then((answer) => answer.ok, () => false), url);
const refresh = (page: Page, url: string): Promise<boolean> =>
  page.evaluate((to) => fetch(to, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: "{}" }).then((answer) => answer.ok, () => false), url);
const fresh = (): string => mkdtempSync(join(tmpdir(), "loep-environment-reads-"));

/** A context of the sweep on its own run, noting what the rules let through. */
async function sweep(dir: string, loggedIn: boolean): Promise<{ page: Page; close: () => Promise<void> }> {
  setRunReads([], undefined, fixedReadsLog(dir, "collect"));
  const context = await newContext(browser, { writes: writeAccess(dir, permission(), "collect"), ...(loggedIn ? { storageState: { cookies: [], origins: [] } } : {}) });
  const page = await context.newPage();
  await page.goto(at(CONSOLE, "/"));
  return {
    page,
    close: async () => {
      await context.close();
      setRunReads([], undefined, null);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("the sweep lets a Connect read to a declared API host through as a read; a write goes through the budget and an undeclared host is refused", async () => {
  const dir = fresh();
  const { page, close } = await sweep(dir, false);
  try {
    assert.equal(await connect(page, at(API, LIST)), true, "the read to the declared API arrives");
    assert.deepEqual([asRead(dir, at(API, LIST)), asWrite(dir, LIST)], [1, 0], "as a read, not a write");
    assert.equal(await connect(page, at(API, CREATE)), true, "a method that creates goes to a declared origin as a write");
    assert.deepEqual([asRead(dir, at(API, CREATE)), asWrite(dir, CREATE)], [0, 1]);
    assert.equal(await connect(page, at(SIBLING, LIST)), false, "a host that was not declared is no part of the test environment");
    assert.equal(arrived(SIBLING, "POST", LIST), 0);
    assert.equal(asRead(dir, at(SIBLING, LIST)), 0);
    await refresh(page, at(AUTHN, "/refresh"));
    assert.deepEqual([asRead(dir, at(AUTHN, "/refresh")), asWrite(dir, "/refresh")], [0, 1], "a run without a login renews nothing as a read");
    assert.deepEqual(fixedReadsUsed([fixedReadsOfSweep(dir)]).map((rule) => rule.id), ["connect-rpc-read"]);
  } finally {
    await close();
  }
});

test("a run without a test environment lets no Connect read through", async () => {
  const context = await newContext(browser, { writes: null });
  try {
    const page = await context.newPage();
    await page.goto(at(CONSOLE, "/"));
    const before = arrived(API, "POST", LIST);
    assert.equal(await connect(page, at(API, LIST)), false);
    assert.equal(arrived(API, "POST", LIST), before);
  } finally {
    await context.close();
  }
});

test("the sweep of a run with a login lets the refresh of the login through as a read, and nothing else that ends in refresh", async () => {
  const dir = fresh();
  const { page, close } = await sweep(dir, true);
  try {
    assert.equal(await refresh(page, at(AUTHN, "/refresh")), true);
    assert.equal(await page.evaluate((to) => fetch(to, { method: "POST", credentials: "include" }).then((answer) => answer.ok, () => false), at(AUTHN, "/refresh")), true, "a refresh without a body, as an app that only sends its cookie");
    assert.deepEqual([asRead(dir, at(AUTHN, "/refresh")), asWrite(dir, "/refresh")], [2, 0], "both as reads");
    assert.equal(await refresh(page, at(CONSOLE, "/auth/refresh")), true, "a path that names the login");
    assert.equal(asRead(dir, at(CONSOLE, "/auth/refresh")), 1);
    // A streamed body with a content type is a body loep cannot read; a refresh of something else is no login. Both go as writes.
    await page.evaluate((to) => {
      const body = new ReadableStream({ start: (controller) => { controller.enqueue(new TextEncoder().encode("{}")); controller.close(); } });
      return fetch(to, { method: "POST", headers: { "content-type": "application/json" }, body, duplex: "half" } as RequestInit).then(() => undefined, () => undefined);
    }, at(AUTHN, "/refresh"));
    assert.equal(asRead(dir, at(AUTHN, "/refresh")), 2, "the streamed body was no read");
    assert.equal(asWrite(dir, "/refresh"), 1, "it went through the budget");
    await refresh(page, at(API, "/api/keys/42/refresh"));
    assert.deepEqual([asRead(dir, at(API, "/api/keys/42/refresh")), asWrite(dir, "/api/keys/42/refresh")], [0, 1]);
  } finally {
    await close();
  }
});

test("a window that may send nothing, such as the check whether the login holds, still reads on the test environment of the run", async () => {
  setRunWrites(writeAccess(run, permission(), "collect"));
  const context = await newContext(browser, { writes: null, storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    await page.goto(at(CONSOLE, "/"));
    const before = arrived(AUTHN, "POST", "/refresh");
    assert.equal(await refresh(page, at(AUTHN, "/refresh")), true, "the renewal of the login is a read, not a write");
    assert.equal(arrived(AUTHN, "POST", "/refresh"), before + 1);
    assert.equal(await connect(page, at(API, CREATE)), false, "a write stays held back");
  } finally {
    await context.close();
    setRunWrites(null);
  }
});

test("a session records a Connect read and a refresh as reads and sends a write through the budget; a strict session gives a declared host outside its scope no free read", async () => {
  const sessionRun = fresh();
  const scopeOf = (strict: boolean): Scope => ({ hosts: [`console.example.localhost:${port}`], siteHosts: [`console.example.localhost:${port}`], baseUrl: at(CONSOLE, "/"), runDir: sessionRun, strict, writes: writeAccess(sessionRun, permission(), "s1") });
  const open = async (strict: boolean): Promise<{ guard: Guard; page: Page; close: () => Promise<void> }> => {
    const guard: Guard = { blocked: [], outsideScopeLoaded: {}, sender: "s1" };
    const context = await newContext(browser, { writes: null });
    await guardContext(context, scopeOf(strict), guard);
    const page = await context.newPage();
    await page.goto(at(CONSOLE, "/"));
    return { guard, page, close: () => context.close() };
  };
  const readOf = (guard: Guard, url: string) => (guard.reads ?? []).filter((entry) => entry.url === url).map((entry) => entry.rule);
  const writeOf = (guard: Guard, path: string) => (guard.passed ?? []).filter((entry) => entry.path === path).length;
  try {
    const { guard, page, close } = await open(false);
    assert.equal(await connect(page, at(API, LIST)), true);
    assert.deepEqual([readOf(guard, at(API, LIST)), writeOf(guard, LIST)], [["connect-rpc-read"], 0]);
    await connect(page, at(API, CREATE));
    assert.deepEqual([readOf(guard, at(API, CREATE)), writeOf(guard, CREATE)], [[], 1], "a method that creates goes as a write, through the budget");
    assert.equal(await connect(page, at(SIBLING, LIST)), false, "a host that was not declared");
    assert.ok(guard.blocked.some((entry) => entry.method === "POST" && entry.url === at(SIBLING, LIST)), JSON.stringify(guard.blocked));
    await refresh(page, at(AUTHN, "/refresh"));
    assert.deepEqual([readOf(guard, at(AUTHN, "/refresh")), writeOf(guard, "/refresh")], [[], 1], "no login in this run yet: no read");
    await close();

    // With a login the session renews it as a read.
    writeFileSync(join(sessionRun, LOGIN_SESSION_FILE), "{}");
    const logged = await open(false);
    assert.equal(await refresh(logged.page, at(AUTHN, "/refresh")), true);
    assert.deepEqual([readOf(logged.guard, at(AUTHN, "/refresh")), writeOf(logged.guard, "/refresh")], [["login-refresh"], 0]);
    await logged.close();

    const strict = await open(true);
    await connect(strict.page, at(API, LIST));
    assert.deepEqual(readOf(strict.guard, at(API, LIST)), [], "a strict session gives a declared host outside its scope no free read");
    await strict.close();
  } finally {
    rmSync(sessionRun, { recursive: true, force: true });
  }
});
