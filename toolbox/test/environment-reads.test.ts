import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, newContext } from "../src/browser/session.ts";
import { environmentReadFor, familyOf, inTestEnvironment, readsByName, REFRESH_MAX_BODY_BYTES, type EnvironmentRequest } from "../src/lib/environment-reads.ts";
import { LOGIN_SESSION_FILE } from "../src/lib/login.ts";
import { fixedReadsLog, fixedReadsOfSweep, fixedReadsUsed, READS_FIXED_LOG, readsAllowedNl, setRunReads, type FixedReadPassed } from "../src/lib/reads.ts";
import { guardContext, type Guard, type Scope } from "../src/session/safety.ts";
import { setRunWrites, writeAccess, type WritePermission } from "../src/lib/writes.ts";

// A single-page app on a test environment reads all its data with Connect calls (POST) to an API on another host under
// the same domain, and renews its short login with a POST to /refresh. The declared test environment and its siblings
// may get those reads, a method that changes something stays held back, and without a test environment nothing passes.

const rpc = (method: string, url: string, contentType = "application/json"): EnvironmentRequest => ({ method, url, headers: { "content-type": contentType, "connect-protocol-version": "1" }, bodyBytes: 2 });
const DECLARED = { origins: ["https://console.example.nl"], loggedIn: false };

test("a method name reads only with Get or List and no word that changes something", () => {
  for (const name of ["ListClusters", "GetOrganization", "GetUserInfo", "GetClusterWorkloadMetrics", "ListPlugins", "ListCategories", "GetSettings", "List", "Get", "ListRunningJobs"]) assert.equal(readsByName(name), true, name);
  for (const name of ["CreateCluster", "UpdateOrganization", "DeleteCluster", "GetOrCreateUser", "ListAndDeleteClusters", "GetInstallToken", "Getaway", "Listen", "InstallPlugin", "SetName", "ResetPassword"]) assert.equal(readsByName(name), false, name);
});

test("the test environment covers its own origins and the hosts under the same parent domain", () => {
  assert.equal(familyOf("console.example.nl"), "example.nl");
  assert.equal(familyOf("example.nl"), null, "a bare domain lends nothing to its suffix");
  assert.equal(familyOf("127.0.0.1"), null);
  assert.equal(inTestEnvironment("https://organization-api.example.nl/x", DECLARED.origins), true);
  assert.equal(inTestEnvironment("https://authn.example.nl/refresh", DECLARED.origins), true);
  assert.equal(inTestEnvironment("https://example.nl/x", DECLARED.origins), false, "the parent itself is no sibling");
  assert.equal(inTestEnvironment("https://deep.api.example.nl/x", DECLARED.origins), true);
  assert.equal(inTestEnvironment("https://example.com/x", DECLARED.origins), false);
  assert.equal(inTestEnvironment("https://notexample.nl/x", DECLARED.origins), false);
  assert.equal(inTestEnvironment("http://api.example.nl/x", DECLARED.origins), false, "another scheme is another origin");
  assert.equal(inTestEnvironment("https://api.example.nl:8443/x", DECLARED.origins), false, "another port too");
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
  assert.equal(read(rpc("POST", "https://organization-api.example.nl/organization.v1.ClusterService/ListClusters"), null), null, "a run without a test environment");
  assert.equal(read(rpc("POST", "https://organization-api.example.nl/organization.v1.ClusterService/ListClusters"), { origins: [], loggedIn: true }), null);
});

test("a refresh of the login is covered only in a run with a login, with a small body, on the test environment", () => {
  const refresh = (url: string, bodyBytes = 0): EnvironmentRequest => ({ method: "POST", url, headers: {}, bodyBytes });
  const loggedIn = { ...DECLARED, loggedIn: true };
  for (const path of ["/refresh", "/auth/token/refresh"]) assert.equal(environmentReadFor(refresh(`https://authn.example.nl${path}`), loggedIn)?.id, "login-refresh", path);
  assert.equal(environmentReadFor(refresh("https://authn.example.nl/refresh"), DECLARED), null, "without a login there is no session to renew");
  assert.equal(environmentReadFor(refresh("https://authn.example.nl/refresh", REFRESH_MAX_BODY_BYTES + 1), loggedIn), null, "a large body is no refresh");
  assert.equal(environmentReadFor(refresh("https://authn.example.com/refresh"), loggedIn), null);
  assert.equal(environmentReadFor(refresh("https://authn.example.nl/refresh/now"), loggedIn), null);
  assert.equal(environmentReadFor(refresh("https://authn.example.nl/refresh-token"), loggedIn), null);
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

// Chromium takes every name under .localhost for this machine: the declared app and the API next to it share a parent domain.
const at = (host: string, path = ""): string => `http://${host}.localhost:${port}${path}`;
const CONSOLE = "console.example";
const API = "organization-api.example";
const ELSEWHERE = "api.elsewhere";
const LIST = "/organization.v1.ClusterService/ListClusters";
const CREATE = "/organization.v1.ClusterService/CreateCluster";

const permission = (): WritePermission => ({ origin: at(CONSOLE), local: true, declaredBy: null, declaredAt: new Date().toISOString() });
const arrived = (host: string, method: string, path: string): number => received.filter((entry) => entry.host === `${host}.localhost` && entry.method === method && entry.path === path).length;

/** Fetch as connect-web does: POST with JSON and the header of the protocol, with the cookies of the site. Whether an answer came back. */
const connect = (page: Page, url: string): Promise<boolean> =>
  page.evaluate((to) => fetch(to, { method: "POST", credentials: "include", headers: { "content-type": "application/json", "connect-protocol-version": "1" }, body: "{}" }).then((answer) => answer.ok, () => false), url);
const refresh = (page: Page, url: string): Promise<boolean> => page.evaluate((to) => fetch(to, { method: "POST", credentials: "include" }).then((answer) => answer.ok, () => false), url);

test("the sweep lets a Connect read to a sibling of the test environment through, notes it, and holds back a write and a live site", async () => {
  setRunReads([], undefined, fixedReadsLog(run, "collect"));
  const context = await newContext(browser, { writes: writeAccess(run, permission(), "collect") });
  try {
    const page = await context.newPage();
    await page.goto(at(CONSOLE, "/"));
    assert.equal(await connect(page, at(API, LIST)), true, "the read to the API next to the app arrives");
    assert.equal(arrived(API, "POST", LIST), 1);
    assert.equal(await connect(page, at(API, CREATE)), false, "a method that creates stays held back");
    assert.equal(arrived(API, "POST", CREATE), 0);
    assert.equal(await connect(page, at(ELSEWHERE, LIST)), false, "a host under another domain is no part of the test environment");
    assert.equal(arrived(ELSEWHERE, "POST", LIST), 0);
    assert.equal(await refresh(page, at("authn.example", "/refresh")), false, "a run without a login renews nothing");
    assert.equal(arrived("authn.example", "POST", "/refresh"), 0);

    const noted = readFileSync(join(run, READS_FIXED_LOG), "utf8").trim().split("\n").map((line) => JSON.parse(line) as FixedReadPassed);
    assert.ok(noted.length >= 1 && noted.every((entry) => entry.rule === "connect-rpc-read" && entry.address === at(API, LIST)), JSON.stringify(noted));
    assert.deepEqual(fixedReadsUsed([fixedReadsOfSweep(run)]).map((rule) => rule.id), ["connect-rpc-read"]);
  } finally {
    await context.close();
    setRunReads([], undefined, null);
    rmSync(join(run, READS_FIXED_LOG), { force: true });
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

test("the sweep of a run with a login lets the refresh of the login through", async () => {
  const context = await newContext(browser, { writes: writeAccess(run, permission(), "collect"), storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    await page.goto(at(CONSOLE, "/"));
    assert.equal(await refresh(page, at("authn.example", "/refresh")), true);
    assert.equal(arrived("authn.example", "POST", "/refresh"), 1);
  } finally {
    await context.close();
  }
});

test("a window that may send nothing, such as the check whether the login holds, still reads on the test environment of the run", async () => {
  setRunWrites(writeAccess(run, permission(), "collect"));
  const context = await newContext(browser, { writes: null, storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    await page.goto(at(CONSOLE, "/"));
    const before = arrived("authn.example", "POST", "/refresh");
    assert.equal(await refresh(page, at("authn.example", "/refresh")), true, "the renewal of the login is a read, not a write");
    assert.equal(arrived("authn.example", "POST", "/refresh"), before + 1);
    assert.equal(await connect(page, at(API, CREATE)), false, "a write stays held back");
  } finally {
    await context.close();
    setRunWrites(null);
  }
});

test("a session records a Connect read and a refresh as reads, and holds back a write; a strict session keeps the sibling out", async () => {
  const sessionRun = mkdtempSync(join(tmpdir(), "loep-environment-session-"));
  const scopeOf = (strict: boolean): Scope => ({ hosts: [`console.example.localhost:${port}`], siteHosts: [`console.example.localhost:${port}`], baseUrl: at(CONSOLE, "/"), runDir: sessionRun, strict, writes: writeAccess(sessionRun, permission(), "s1") });
  try {
    const guard: Guard = { blocked: [], outsideScopeLoaded: {}, sender: "s1" };
    const context = await newContext(browser, { writes: null });
    await guardContext(context, scopeOf(false), guard);
    const page = await context.newPage();
    await page.goto(at(CONSOLE, "/"));
    assert.equal(await connect(page, at(API, LIST)), true);
    assert.equal(await connect(page, at(API, CREATE)), false);
    assert.equal(await refresh(page, at("authn.example", "/refresh")), false, "no login in this run yet");
    assert.ok((guard.reads ?? []).some((entry) => entry.rule === "connect-rpc-read" && entry.fixed === true && entry.url === at(API, LIST)), JSON.stringify(guard.reads));
    assert.ok(guard.blocked.some((entry) => entry.method === "POST" && entry.url === at(API, CREATE)), JSON.stringify(guard.blocked));
    await context.close();

    // With a login the session renews it.
    writeFileSync(join(sessionRun, LOGIN_SESSION_FILE), "{}");
    const loggedIn = await newContext(browser, { writes: null });
    const loggedGuard: Guard = { blocked: [], outsideScopeLoaded: {}, sender: "s1" };
    await guardContext(loggedIn, scopeOf(false), loggedGuard);
    const loggedPage = await loggedIn.newPage();
    await loggedPage.goto(at(CONSOLE, "/"));
    assert.equal(await refresh(loggedPage, at("authn.example", "/refresh")), true);
    assert.ok((loggedGuard.reads ?? []).some((entry) => entry.rule === "login-refresh"), JSON.stringify(loggedGuard.reads));
    await loggedIn.close();

    const strict = await newContext(browser, { writes: null });
    const strictGuard: Guard = { blocked: [], outsideScopeLoaded: {}, sender: "s1" };
    await guardContext(strict, scopeOf(true), strictGuard);
    const strictPage = await strict.newPage();
    await strictPage.goto(at(CONSOLE, "/"));
    const before = arrived(API, "POST", LIST);
    assert.equal(await connect(strictPage, at(API, LIST)), false, "a strict session keeps a host out that the inventory did not set");
    assert.equal(arrived(API, "POST", LIST), before);
    await strict.close();
  } finally {
    rmSync(sessionRun, { recursive: true, force: true });
  }
});
