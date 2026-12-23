import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { Page } from "playwright";
import { login, type LoginOptions } from "../src/commands/login.ts";
import { loginForRun, setRunLogin } from "../src/lib/login.ts";
import { loginExpiredNl, readBlockades } from "../src/session/blockade.ts";
import { Daemon, type Response } from "../src/session/daemon.ts";
import { loginHolds } from "../src/session/probe.ts";
import { scopeForRun } from "../src/session/safety.ts";
import { tempDir } from "./temp-dir.ts";

// A site that leaves logging in to another party, on another origin. The party shows its form only to a visitor
// the site sent, with the request in the address: opened by itself it answers with an error.
let site: Server;
let party: Server;
let siteOrigin: string;
let partyOrigin: string;
let scratch: string;
const sessions = new Set<string>();
const requests = new Set<string>();
let count = 0;
/**
 * What the site does to a page behind the login: `mistake` sends a visitor with a session to the login as well, `elsewhere` sends it to an address nobody
 * agreed on, a number is an error page. */
let trouble: "mistake" | "elsewhere" | number | null = null;
/** The site has a login page of its own. */
let ownLogin = false;
/** The party asks for a key of the device, so no password field shows. */
let withKey = false;

const send = (response: ServerResponse, status: number, body: string): void => void response.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="nl"><head><title>Site</title></head><body>${body}</body></html>`);
const listen = async (handler: (url: URL, request: IncomingMessage, response: ServerResponse) => void): Promise<[Server, string]> => {
  const server = createServer((request, response) => handler(new URL(request.url ?? "/", "http://x"), request, response));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return [server, `http://127.0.0.1:${(server.address() as AddressInfo).port}`];
};

before(async () => {
  scratch = tempDir("loep-login-party-");
  [site, siteOrigin] = await listen((url, request, response) => {
    if (url.pathname === "/terug") {
      const session = `sessie-abcdefghijk-${++count}-0123456789`;
      sessions.add(session);
      return void response.writeHead(302, { "set-cookie": `sid=${session}; Path=/`, location: "/mijn/" }).end();
    }
    if (url.pathname === "/inloggen") return send(response, 200, `<form action="/terug"><label>Wachtwoord <input type="password" id="wachtwoord"></label><button>Inloggen</button></form>`);
    if (!url.pathname.startsWith("/mijn/")) return send(response, 200, `<a href="/mijn/">Inloggen</a>`);
    if (typeof trouble === "number") return send(response, trouble, "<h1>Fout</h1>");
    const session = /sid=([^;]+)/.exec(request.headers.cookie ?? "")?.[1];
    if (trouble === null && session && sessions.has(session)) return send(response, 200, "<h1>Mijn zaken</h1>");
    if (trouble === "elsewhere") return void response.writeHead(302, { location: "http://127.0.0.1:9/ergens" }).end();
    if (ownLogin) return void response.writeHead(302, { location: "/inloggen" }).end();
    const id = `r${++count}`;
    requests.add(id);
    response.writeHead(302, { location: `${partyOrigin}/login?verzoek=${id}` }).end();
  });
  [party, partyOrigin] = await listen((url, _, response) => {
    if (url.pathname === "/klaar") return void response.writeHead(302, { location: `${siteOrigin}/terug` }).end();
    if (!requests.has(url.searchParams.get("verzoek") ?? "")) return send(response, 400, "<h1>Ongeldig verzoek</h1>");
    if (withKey) return send(response, 200, `<form action="/klaar"><button>Inloggen met een sleutel</button></form>`);
    send(response, 200, `<form action="/klaar"><label>Wachtwoord <input type="password" id="wachtwoord"></label><button>Inloggen</button></form>`);
  });
});

beforeEach(() => {
  trouble = null;
  withKey = false;
  ownLogin = false;
});

after(async () => {
  setRunLogin(null);
  for (const server of [site, party]) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  rmSync(scratch, { recursive: true, force: true });
});

const typePassword = async (page: Page): Promise<void> => {
  assert.equal(await page.locator("#wachtwoord").count(), 1, `a form to log in on ${page.url()}`);
  await page.fill("#wachtwoord", "geheim");
  await Promise.all([page.waitForURL("**/mijn/"), page.click("button")]);
};
const logIn = (run: string, options: Partial<LoginOptions> = {}) => login({ run, headless: true, say: () => undefined, act: typePassword, ...options });

/** A run in which a person logged in once. */
async function runWithLogin(name: string): Promise<string> {
  const run = join(scratch, name);
  mkdirSync(run, { recursive: true });
  await logIn(run, { url: `${siteOrigin}/mijn/`, role: "aanvrager" });
  return run;
}
const addInventory = (run: string): void => writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: `${siteOrigin}/`, origin: siteOrigin, pages: [{ url: `${siteOrigin}/mijn/` }] }));

test("logging in again without an address works at a site where another party logs in, before and after the inventory and with --idle", { timeout: 120_000 }, async () => {
  const run = await runWithLogin("again");
  assert.equal(loginForRun(run)!.loginUrl, `${partyOrigin}/login`);
  const mark = async (options: Partial<LoginOptions> = {}) => {
    const { origin, loginUrl, landingUrl, role } = (await logIn(run, options)).mark;
    return { origin, loginUrl, landingUrl, role };
  };
  const same = { origin: siteOrigin, loginUrl: `${partyOrigin}/login`, landingUrl: `${siteOrigin}/mijn/`, role: "aanvrager" };
  assert.deepEqual(await mark(), same);
  addInventory(run);
  assert.deepEqual(await mark(), same);
  assert.deepEqual(await mark({ idle: true }), same);
  // No password field to know the login page by: the one noted before stands.
  withKey = true;
  assert.deepEqual(await mark({ act: async (page) => void (await Promise.all([page.waitForURL("**/mijn/"), page.click("button")])) }), same);
});

test("an error page of the site says nothing about the session: only the page itself ends the pause", { timeout: 60_000 }, async () => {
  const run = await runWithLogin("error-page");
  assert.equal(await loginHolds(run), true);
  for (const status of [503, 403, 401]) {
    trouble = status;
    assert.equal(await loginHolds(run), null, String(status));
  }
  trouble = "mistake";
  assert.equal(await loginHolds(run), false);
});

const sessionOf = async (run: string) => {
  addInventory(run);
  setRunLogin(run);
  const daemon = await Daemon.create(run, await scopeForRun(run, {}), { navigationDelayMs: 20, secondBrowsers: false });
  await daemon.handle({ op: "start", session: "a" });
  const open = (): Promise<Response> => daemon.handle({ op: "command", session: "a", command: "open", args: [`${siteOrigin}/mijn/`], options: {} });
  return { daemon, open, notes: () => readBlockades(run).filter((entry) => entry.reason === "login") };
};
const errorOf = (response: Response): string => String((response.print as { error?: string }).error ?? "");

test("a session that ran out is noticed where the login is at another party, outside the scope", { timeout: 120_000 }, async () => {
  const run = await runWithLogin("party");
  const { daemon, open, notes } = await sessionOf(run);
  try {
    assert.equal((await open()).ok, true);
    // A page that does not load for another reason is no login that ran out.
    trouble = "elsewhere";
    assert.doesNotMatch(errorOf(await open()), /inlogsessie/);
    assert.deepEqual(notes(), []);
    trouble = null;
    sessions.clear();
    assert.match(errorOf(await open()), /^de inlogsessie is verlopen: /);
    assert.equal(notes().length, 1);
    assert.ok(await loginExpiredNl(run));
    await logIn(run);
    assert.equal(await loginExpiredNl(run), null);
    assert.equal((await open()).ok, true);
  } finally {
    await daemon.close();
  }
});

test("a site that sent a live session to the login by mistake: once pending lifts the pause, the running process asks the site again", { timeout: 120_000 }, async () => {
  ownLogin = true;
  const run = await runWithLogin("mistake");
  const { daemon, open, notes } = await sessionOf(run);
  try {
    trouble = "mistake";
    assert.match(errorOf(await open()), /^de inlogsessie is verlopen: /);
    trouble = null;
    assert.equal((await open()).ok, false, "as long as nobody looked, the site is not asked page after page");
    trouble = 503;
    assert.ok(await loginExpiredNl(run), "an error page does not lift the pause");
    trouble = null;
    assert.equal(await loginExpiredNl(run), null);
    const opened = await open();
    assert.equal(opened.ok, true, JSON.stringify(opened.print));
    assert.deepEqual(notes().map((entry) => entry.back !== undefined), [true], "and it is not noted again");
    // It ran out for real after that: noted anew.
    sessions.clear();
    assert.match(errorOf(await open()), /^de inlogsessie is verlopen: /);
    assert.equal(notes().length, 2);
    assert.ok(await loginExpiredNl(run));
  } finally {
    await daemon.close();
  }
});
