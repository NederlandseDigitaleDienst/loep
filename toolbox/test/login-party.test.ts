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
import { readAllObservations } from "../src/session/observations.ts";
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
/** What the site does to a page behind the login: `mistake` sends a visitor with a session to the login as well, a number is an error page. */
let trouble: "mistake" | number | null = null;
/** The pages behind the login are an app: they open for anybody, and a script sends a visitor without a session on. */
let byScript = false;
/** The app gets its data from an API on a host of its own, which nobody told the run about, with a cookie only that host gets. */
let withApi = false;
const apiSessions = new Set<string>();
/** Every request the login party got. */
let partyRequests = 0;
/** The party keeps a session of its own, and then logs the browser in again without asking anything. */
let partyRemembers = false;
/** How often the party did that, and how often the page the person points at was asked for. */
let silentLogins = 0;
let landings = 0;
/** The site has a login page of its own. */
let ownLogin = false;
/** The party asks for a key of the device, so no password field shows. */
let withKey = false;

const send = (response: ServerResponse, status: number, body: string): void => void response.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="nl"><head><title>Site</title></head><body>${body}</body></html>`);
const SITE = "zaken.voorbeeld.localhost";
/** A party with a domain of its own, and one that shares the domain of the site, where a cookie of that domain goes to both. */
const PARTY = "inloggen.anders.localhost";
const PARTY_SAME_DOMAIN = "inloggen.voorbeeld.localhost";
const API = "gegevens.voorbeeld.localhost";
let partyPort: string;
const listen = async (handler: (url: URL, request: IncomingMessage, response: ServerResponse) => void): Promise<[Server, string]> => {
  const server = createServer((request, response) => handler(new URL(request.url ?? "/", "http://x"), request, response));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return [server, String((server.address() as AddressInfo).port)];
};

before(async () => {
  scratch = tempDir("loep-login-party-");
  let sitePort: string;
  [site, sitePort] = await listen((url, request, response) => {
    if (url.pathname === "/terug") {
      const session = `sessie-abcdefghijk-${++count}-0123456789`;
      sessions.add(session);
      return void response.writeHead(302, { "set-cookie": `sid=${session}; Path=/${withApi ? "" : "; Domain=voorbeeld.localhost"}`, location: withApi ? `http://${API}:${partyPort}/start` : "/mijn/" }).end();
    }
    if (url.pathname === "/inloggen") return send(response, 200, `<form action="/terug"><label>Wachtwoord <input type="password" id="wachtwoord"></label><button>Inloggen</button></form>`);
    if (url.pathname === "/venster") return void response.writeHead(302, { location: `${partyOrigin}/venster` }).end();
    // An ordinary page: a window of another party, one that is sent there, a message to a counter and a picture.
    if (url.pathname === "/gewoon") return send(response, 200, `<h1>Nieuws</h1><iframe src="${partyOrigin}/venster"></iframe><iframe src="/venster"></iframe><img src="${partyOrigin}/p.gif" alt=""><script>fetch("${partyOrigin}/teller", { method: "POST", body: "x" }).catch(() => undefined)</script>`);
    if (url.pathname === "/mijn/") landings++;
    if (!url.pathname.startsWith("/mijn/")) return send(response, 200, `<a href="/mijn/">Inloggen</a>`);
    if (typeof trouble === "number") return send(response, trouble, "<h1>Fout</h1>");
    if (withApi) {
      const id = `r${++count}`;
      requests.add(id);
      const target = ownLogin ? "/inloggen" : `${partyOrigin}/login?verzoek=${id}`;
      return send(response, 200, `<h1>Mijn zaken</h1><p>Laden</p><script>fetch("http://${API}:${partyPort}/zaken", { credentials: "include" }).then((answer) => { if (answer.status === 401) location.href = "${target}"; else document.querySelector("p").textContent = "Drie zaken"; })</script>`);
    }
    const session = /sid=([^;]+)/.exec(request.headers.cookie ?? "")?.[1];
    if (trouble === null && session && sessions.has(session)) return send(response, 200, "<h1>Mijn zaken</h1>");
    if (ownLogin) return void response.writeHead(302, { location: "/inloggen" }).end();
    const id = `r${++count}`;
    requests.add(id);
    if (byScript) return send(response, 200, `<h1>Mijn zaken</h1><p>Laden</p><script>setTimeout(() => { location.href = "${partyOrigin}/login?verzoek=${id}"; }, 200)</script>`);
    response.writeHead(302, { location: `${partyOrigin}/login?verzoek=${id}` }).end();
  });
  siteOrigin = `http://${SITE}:${sitePort}`;
  [party, partyPort] = await listen((url, request, response) => {
    if ((request.headers.host ?? "").startsWith(API)) {
      const session = `api-abcdefghijk-${++count}-0123456789`;
      if (url.pathname === "/start") {
        apiSessions.add(session);
        return void response.writeHead(302, { "set-cookie": `api=${session}; Path=/`, location: `${siteOrigin}/mijn/` }).end();
      }
      const known = apiSessions.has(/api=([^;]+)/.exec(request.headers.cookie ?? "")?.[1] ?? "");
      return void response.writeHead(known ? 200 : 401, { "access-control-allow-origin": siteOrigin, "access-control-allow-credentials": "true" }).end();
    }
    partyRequests++;
    // The session of the party, on the widest domain it can name.
    const domain = new URL(partyOrigin).hostname.split(".").slice(1).join(".");
    if (url.pathname === "/klaar") return void response.writeHead(302, { ...(partyRemembers ? { "set-cookie": `partij=partij-abcdefghijk-0123456789; Path=/; Domain=${domain}` } : {}), location: `${siteOrigin}/terug` }).end();
    if (!requests.has(url.searchParams.get("verzoek") ?? "")) return send(response, 400, "<h1>Ongeldig verzoek</h1>");
    if (/partij=/.test(request.headers.cookie ?? "")) {
      silentLogins++;
      return void response.writeHead(302, { location: `${siteOrigin}/terug` }).end();
    }
    if (withKey) return send(response, 200, `<form action="/klaar"><button>Inloggen met een sleutel</button></form>`);
    send(response, 200, `<form action="/klaar"><label>Wachtwoord <input type="password" id="wachtwoord"></label><button>Inloggen</button></form>`);
  });
});

beforeEach(() => {
  trouble = null;
  withKey = false;
  ownLogin = false;
  byScript = false;
  withApi = false;
  partyRemembers = false;
  silentLogins = 0;
  partyOrigin = `http://${PARTY}:${partyPort}`;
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
  await page.waitForSelector("#wachtwoord", { timeout: 10_000 }).catch(() => assert.fail(`no form to log in on ${page.url()}`));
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
  const open = (path = "/mijn/"): Promise<Response> => daemon.handle({ op: "command", session: "a", command: "open", args: [`${siteOrigin}${path}`], options: {} });
  return { daemon, open, notes: () => readBlockades(run).filter((entry) => entry.reason === "login") };
};
const errorOf = (response: Response): string => String((response.print as { error?: string }).error ?? "");

test("a session that ran out is noticed where the login is at another party, outside the scope", { timeout: 120_000 }, async () => {
  const run = await runWithLogin("party");
  const { daemon, open, notes } = await sessionOf(run);
  try {
    assert.equal((await open()).ok, true);
    // A page that is sent to another party while the session holds is no login that ran out: the page pointed at decides.
    assert.match(errorOf(await open("/venster")), /ERR_BLOCKED_BY_CLIENT/);
    assert.deepEqual(notes(), []);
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

for (const [where, host] of [["on a domain of its own", PARTY], ["on the domain of the site", PARTY_SAME_DOMAIN]] as const) {
  for (const how of ["by a redirect", "by a script"] as const) {
    test(`a party ${where} that still knows the browser does not log it in again: sent there ${how}, the session ran out`, { timeout: 180_000 }, async () => {
      partyOrigin = `http://${host}:${partyPort}`;
      partyRemembers = true;
      byScript = how === "by a script";
      const run = await runWithLogin(`remembers-${host}-${byScript}`);
      silentLogins = 0;
      partyRequests = 0;
      const { daemon, open, notes } = await sessionOf(run);
      try {
        assert.equal(await loginHolds(run), true);
        assert.equal((await open()).ok, true);
        assert.deepEqual(notes(), []);
        sessions.clear();
        assert.equal(await loginHolds(run), false);
        assert.match(errorOf(await open()), /^de inlogsessie is verlopen: /);
        assert.equal(notes().length, 1);
        assert.ok(await loginExpiredNl(run));
        assert.deepEqual([partyRequests, silentLogins], [0, 0], "the party was never asked");
        assert.equal(sessions.size, 0, "and no session came of it");
        partyRemembers = false;
        await logIn(run);
        assert.equal(await loginExpiredNl(run), null);
        assert.equal((await open()).ok, true);
      } finally {
        await daemon.close();
      }
    });
  }
}

for (const own of [true, false]) {
  test(`an app with its data and a session on an API the run does not know leaves the pause after a new login, ${own ? "with a login page of its own" : "with a login party"}`, { timeout: 180_000 }, async () => {
    withApi = true;
    ownLogin = own;
    partyRemembers = !own;
    const run = await runWithLogin(`api-${own}`);
    partyRequests = 0;
    const { daemon, open, notes } = await sessionOf(run);
    try {
      assert.equal((await open()).ok, true);
      assert.equal(await loginHolds(run), true, "the check sees the page an agent sees");
      apiSessions.clear();
      assert.match(errorOf(await open()), /^de inlogsessie is verlopen: /);
      assert.equal(notes().length, 1);
      assert.ok(await loginExpiredNl(run));
      assert.equal(partyRequests, 0, "the party was never asked");
      await logIn(run);
      assert.equal(await loginExpiredNl(run), null);
      assert.equal((await open()).ok, true);
    } finally {
      await daemon.close();
    }
  });
}

test("an ordinary page with a window of another party and a message to it that is held back asks nothing about the session, nor does a run without a login", { timeout: 120_000 }, async () => {
  const run = await runWithLogin("ordinary");
  const { daemon, open, notes } = await sessionOf(run);
  try {
    landings = 0;
    const opened = await open("/gewoon");
    assert.equal(opened.ok, true, JSON.stringify(opened.print));
    const [last] = (await readAllObservations(run)).slice(-1);
    // The windows of the party load, as for any visitor; what the page sends to it does not go.
    assert.deepEqual(last!.blocked.map((entry) => [entry.method, new URL(entry.url).pathname]), [["POST", "/teller"]]);
    assert.equal(landings, 0, "the page the person pointed at is not opened for it");
    assert.deepEqual(notes(), []);
  } finally {
    await daemon.close();
  }
  const without = join(scratch, "without");
  mkdirSync(without, { recursive: true });
  const plain = await sessionOf(without);
  try {
    landings = 0;
    assert.doesNotMatch(errorOf(await plain.open()), /inlogsessie/);
    assert.equal(landings, 1);
    assert.deepEqual(readBlockades(without), []);
  } finally {
    await plain.daemon.close();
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
