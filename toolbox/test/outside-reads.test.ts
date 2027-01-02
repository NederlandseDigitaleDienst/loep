import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Page } from "playwright";
import { launchBrowser, loadPage, newContext, settlePage } from "../src/browser/session.ts";
import { fixedReadsLog, fixedReadsOfSweep, fixedReadsUsed, loadFixedReads, READS_FIXED_LOG, setFixedReads, setRunReads, type FixedRead, type FixedReadPassed } from "../src/lib/reads.ts";
import { LOGIN_SESSION_FILE } from "../src/lib/login.ts";
import { Daemon } from "../src/session/daemon.ts";
import { guardContext, scopeForRun, setRunScope, type Guard } from "../src/session/safety.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";
import { tempDir } from "./temp-dir.ts";

// A feedback window of another party: its script fetches its settings with a GET from a host outside the run, and only then
// shows the window. A session without --strict and the sweep both let that read through, so both measure the window; the
// host does not join the run, so a POST to it stays held back. A player of another party asks its own host with a POST what
// to play: a fixed read rule lets exactly that path through, in a session and in the sweep, and nothing else on that host.
let site: FixtureServer;
let run: string;

before(async () => {
  site = await startServer();
  run = tempDir("loep-outside-reads-");
  // The inventory of a run on the fixture site alone: the other name of the server was not given with --also-origin.
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: `${site.origin}/`, origin: site.origin, origins: [site.origin], notFoundProbe: `${site.origin}/nope`, pages: [{ url: `${site.origin}/survey-elsewhere.html` }] }));
});

after(async () => {
  setRunScope(null);
  setFixedReads(null);
  await site.close();
  rmSync(run, { recursive: true, force: true });
});

const SURVEY = "/survey-elsewhere.html";
const PLAYER = "/player-elsewhere.html";
const CHAT = "/chat-elsewhere.html";
const READER = "/reader-elsewhere.html";
const PLAYER_FORM = "/player-form-elsewhere.html";
const outside = (method: string, path: string): number => site.requests.filter((request) => request.host === "localhost" && request.method === method && request.path === path).length;
// A fixed rule for the player on the other name of the fixture server; the real rules name hosts no test may reach.
const playerRule = (): FixedRead => ({ id: "testspeler", method: "POST", origin: site.otherOrigin, path: "/player-data/player", reasonNl: "De speler van de testsite vraagt hiermee op wat hij gaat afspelen." });

async function shown(page: Page, path: string): Promise<Record<string, string | boolean>> {
  await loadPage(page, `${site.origin}${path}`);
  await settlePage(page);
  return page.evaluate(() => ({
    dialog: document.getElementById("enquete") !== null,
    own: document.getElementById("eigen")?.textContent ?? "",
    player: document.getElementById("speler")?.textContent ?? "",
    other: document.getElementById("ander")?.textContent ?? "",
  }));
}

test("the sweep lets a GET of the page to a host outside the run through, and a POST only where a fixed read rule covers it", async () => {
  const browser = await launchBrowser();
  try {
    setRunScope(run);
    setFixedReads([]);
    const asked = outside("GET", "/survey-config");
    const survey = await shown(await (await newContext(browser, { writes: null })).newPage(), SURVEY);
    assert.equal(survey.dialog, true, "the window of the other party appears in the sweep");
    assert.equal(survey.own, "Wat vindt u van deze pagina?", "the same read from the site itself arrives");
    assert.equal(outside("GET", "/survey-config"), asked + 1, "the host outside the run was asked once");

    const without = await shown(await (await newContext(browser, { writes: null })).newPage(), PLAYER);
    assert.deepEqual([without.player, without.other], ["", ""], "without a rule no POST of the player leaves");
    assert.equal(outside("POST", "/player-data/player"), 0);

    assert.ok(!existsSync(join(run, READS_FIXED_LOG)), "nothing passed, so nothing is noted");

    setFixedReads([playerRule()]);
    setRunReads([], undefined, fixedReadsLog(run, "collect"));
    const withRule = await shown(await (await newContext(browser, { writes: null })).newPage(), PLAYER);
    assert.equal(withRule.player, "Antwoord op /player-data/player", "the POST the rule covers passes");
    assert.equal(withRule.other, "", "a POST to another path of the same host stays held back");
    assert.equal(outside("POST", "/player-data/other"), 0);
    // The sweep notes what the fixed rule let through, without the query, so the report names the rule also when no session used it.
    const noted = readFileSync(join(run, READS_FIXED_LOG), "utf8").trim().split("\n").map((line) => JSON.parse(line) as FixedReadPassed);
    assert.deepEqual([...new Set(noted.map((entry) => `${entry.source} ${entry.method} ${entry.address} ${entry.rule}`))], [`collect POST ${site.otherOrigin}/player-data/player testspeler`]);
    assert.deepEqual(fixedReadsUsed([fixedReadsOfSweep(run)], [playerRule()]).map((rule) => rule.id), ["testspeler"]);

    const covered = outside("POST", "/player-data/player");
    await shown(await (await newContext(browser, { writes: null })).newPage(), PLAYER_FORM);
    assert.equal(outside("POST", "/player-data/player"), covered, "a form that posts to the covered address is a navigation, and stays held back");
  } finally {
    setRunScope(null);
    setFixedReads(null);
    setRunReads([], undefined, null);
    rmSync(join(run, READS_FIXED_LOG), { force: true });
    await browser.close();
  }
});

test("a session on the same run shows the window too, passes the covered POST as a read, and holds back any other POST", async () => {
  setFixedReads([playerRule()]);
  const daemon = await Daemon.create(run, await scopeForRun(run, {}), { navigationDelayMs: 0, secondBrowsers: false });
  try {
    await daemon.handle({ op: "start", session: "main" });
    const loep = (command: string, ...args: string[]) => daemon.handle({ op: "command", session: "main", command, args, options: {} });
    const opened = await loep("open", SURVEY);
    assert.equal(opened.ok, true, JSON.stringify(opened.print));
    assert.ok(!((opened.print.blocked as string[] | undefined) ?? []).some((line) => line.includes("/survey-config")), JSON.stringify(opened.print.blocked));
    const found = await loep("find", "Feedbackformulier sluiten");
    assert.equal(((found.print as { found?: string[] }).found ?? []).length, 1, "the window of the other party is on the page");

    const player = await loep("open", PLAYER);
    assert.equal(player.ok, true, JSON.stringify(player.print));
    assert.deepEqual(player.print.read, [`POST ${site.otherOrigin}/player-data/player?prettyPrint=false (leesverzoek testspeler)`], "the covered POST is recorded as a read");
    assert.ok((player.print.blocked as string[]).some((line) => line.includes(`POST ${site.otherOrigin}/player-data/other`)), JSON.stringify(player.print.blocked));
    assert.equal(((await loep("find", "Antwoord op /player-data/player")).print as { found?: string[] }).found?.length, 1, "the player got its answer");
    assert.equal(outside("POST", "/player-data/other"), 0, "the other path of that host was sent nothing");

    const covered = outside("POST", "/player-data/player");
    const form = await loep("open", PLAYER_FORM);
    assert.equal(form.print.read, undefined, "a form that posts to the covered address is no read");
    assert.ok((form.print.blocked as string[]).some((line) => line.includes(`POST ${site.otherOrigin}/player-data/player`)), JSON.stringify(form.print.blocked));
    assert.equal(outside("POST", "/player-data/player"), covered, "the form was sent nothing");
  } finally {
    await daemon.close();
    setFixedReads(null);
  }
});

test("a session loads the window and connects the chat of another party without joining its host to the run, and sends nothing (#965)", async () => {
  const daemon = await Daemon.create(run, await scopeForRun(run, {}), { navigationDelayMs: 0, secondBrowsers: false });
  try {
    await daemon.handle({ op: "start", session: "chat" });
    const loep = (command: string, ...args: string[]) => daemon.handle({ op: "command", session: "chat", command, args, options: {} });
    const refs = async (what: string): Promise<string[]> => ((await loep("find", what)).print as { found?: string[] }).found ?? [];
    site.socketMessages.length = 0;
    const opened = await loep("open", CHAT);
    assert.equal(opened.ok, true, JSON.stringify(opened.print));
    assert.equal(opened.print.blocked, undefined, "loading the page holds nothing back");
    assert.equal((await refs("Verbonden")).length, 1, "the chat is connected");
    assert.equal(site.requests.filter((request) => request.host === "localhost" && request.path === "/elsewhere.html").length, 1, "the window followed the redirect of its own party");

    const sent = await loep("click", (await refs("role:button"))[0]!.split(" ")[0]!);
    assert.deepEqual(sent.print.blocked, [`socket: SEND ${site.otherOrigin.replace("http", "ws")}/chat`], "a message is held back as sending, not as an address outside the run");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(site.socketMessages, [], "and it never arrived");

    // The host is no page of the run: the tab itself does not go there, by a link or by its address.
    const link = await loep("click", (await refs("Naar de andere partij"))[0]!.split(" ")[0]!);
    assert.ok((link.print.blocked as string[]).includes(`scope: GET ${site.otherOrigin}/player.html`), JSON.stringify(link.print));
    assert.equal((await loep("open", `${site.otherOrigin}/player.html`)).ok, false);
    assert.equal(outside("GET", "/player.html"), 0);
  } finally {
    await daemon.close();
  }
});

test("a strict session loads no window and connects no chat of another party", async () => {
  const daemon = await Daemon.create(run, await scopeForRun(run, { strict: true }), { navigationDelayMs: 0, secondBrowsers: false });
  try {
    await daemon.handle({ op: "start", session: "streng" });
    const connected = outside("GET", "/chat");
    const framed = outside("GET", "/redirect-out");
    const opened = await daemon.handle({ op: "command", session: "streng", command: "open", args: [CHAT], options: {} });
    assert.deepEqual([...(opened.print.blocked as string[])].sort(), [`scope: GET ${site.otherOrigin}/redirect-out`, `scope: GET ${site.otherOrigin.replace("http", "ws")}/chat`]);
    assert.deepEqual([outside("GET", "/chat"), outside("GET", "/redirect-out")], [connected, framed]);
  } finally {
    await daemon.close();
  }
});

test("a chat of another party that would get a login token of the site is not connected", async () => {
  // In a run with a login a token the site handed out can stand in the protocols a page names for its socket.
  const browser = await launchBrowser();
  try {
    const guard: Guard = { blocked: [], outsideScopeLoaded: {}, sender: "test" };
    const context = await newContext(browser, { writes: null });
    await guardContext(context, await scopeForRun(run, {}), guard);
    const page = await context.newPage();
    await loadPage(page, `${site.origin}${PLAYER_FORM}`);
    const connected = outside("GET", "/chat");
    writeFileSync(join(run, LOGIN_SESSION_FILE), "{}");
    await page.evaluate((origin) => void new WebSocket(`${origin.replace("http", "ws")}/chat`, ["bearer", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl"]), site.otherOrigin);
    await page.waitForTimeout(300);
    assert.equal(outside("GET", "/chat"), connected, "the socket was not opened");
    assert.ok(guard.blocked.some((entry) => entry.kind === "scope" && entry.resourceType === "websocket" && /inlogtoken/.test(entry.reasonNl ?? "")), JSON.stringify(guard.blocked));
  } finally {
    rmSync(join(run, LOGIN_SESSION_FILE), { force: true });
    await browser.close();
  }
});

test("a site on the internet does not get a window or a socket on this machine loaded", async () => {
  const browser = await launchBrowser();
  try {
    const guard: Guard = { blocked: [], outsideScopeLoaded: {}, sender: "test" };
    const context = await newContext(browser, { writes: null });
    await guardContext(context, { hosts: ["www.example.nl"], siteHosts: ["www.example.nl"], baseUrl: "https://www.example.nl/", strict: false }, guard);
    const page = await context.newPage();
    await page.evaluate((local) => {
      for (const src of [`${local}/player.html`, "http://10.1.2.3/beheer"]) {
        const frame = document.createElement("iframe");
        frame.src = src;
        document.body.append(frame);
      }
      new WebSocket(`${local.replace("http", "ws")}/chat`);
    }, site.origin);
    await page.waitForTimeout(500);
    assert.deepEqual(guard.blocked.map((entry) => `${entry.kind} ${entry.url}`).sort(), [`scope ${site.origin}/player.html`, "scope http://10.1.2.3/beheer", `scope ${site.origin.replace("http", "ws")}/chat`].sort());
  } finally {
    await browser.close();
  }
});

test("a strict session holds back the read of the window and the POST of the player alike", async () => {
  setFixedReads([playerRule()]);
  const daemon = await Daemon.create(run, await scopeForRun(run, { strict: true }), { navigationDelayMs: 0, secondBrowsers: false });
  try {
    await daemon.handle({ op: "start", session: "streng" });
    const loep = (command: string, ...args: string[]) => daemon.handle({ op: "command", session: "streng", command, args, options: {} });
    const opened = await loep("open", SURVEY);
    assert.ok((opened.print.blocked as string[]).includes(`scope: GET ${site.otherOrigin}/survey-config`), JSON.stringify(opened.print.blocked));
    assert.deepEqual(((await loep("find", "Feedbackformulier sluiten")).print as { found?: string[] }).found ?? [], []);
    const player = await loep("open", PLAYER);
    assert.equal(player.print.read, undefined, "no read passes in a strict scope");
    assert.ok((player.print.blocked as string[]).some((line) => line.includes(`POST ${site.otherOrigin}/player-data/player`)), JSON.stringify(player.print.blocked));
  } finally {
    await daemon.close();
    setFixedReads(null);
  }
});

test("a request to a host outside the run with an authorization header is held back, also without a login and also where a fixed read rule covers it", async () => {
  setFixedReads([playerRule()]);
  const browser = await launchBrowser();
  const send = (page: Page, url: string, method: string): Promise<void> => page.evaluate(([to, how]) => fetch(to!, { method: how, headers: { authorization: "Bearer los-token-zonder-inlog" } }).then(() => undefined, () => undefined), [url, method]);
  try {
    const guard: Guard = { blocked: [], outsideScopeLoaded: {}, sender: "test" };
    const context = await newContext(browser, { writes: null });
    await guardContext(context, await scopeForRun(run, {}), guard);
    const page = await context.newPage();
    await loadPage(page, `${site.origin}${SURVEY}`);
    const asked = outside("GET", "/survey-config");
    const posted = outside("POST", "/player-data/player");
    await send(page, `${site.otherOrigin}/survey-config`, "GET");
    await send(page, `${site.otherOrigin}/player-data/player`, "POST");
    assert.equal(outside("GET", "/survey-config"), asked, "the GET with the header was not sent");
    assert.equal(outside("POST", "/player-data/player"), posted, "nor the POST the fixed rule covers");
    for (const [method, path] of [["GET", "/survey-config"], ["POST", "/player-data/player"]]) {
      assert.ok(guard.blocked.some((entry) => entry.kind === "scope" && entry.method === method && entry.url === `${site.otherOrigin}${path}` && /authorization/.test(entry.reasonNl ?? "")), JSON.stringify(guard.blocked));
    }
    assert.equal((guard.reads ?? []).length, 0, "no read was recorded for it");
    await context.close();

    // The sweep holds them back the same way.
    setRunScope(run);
    const sweep = await newContext(browser, { writes: null });
    const swept = await sweep.newPage();
    await loadPage(swept, `${site.origin}${SURVEY}`);
    const before = outside("GET", "/survey-config");
    await send(swept, `${site.otherOrigin}/survey-config`, "GET");
    await send(swept, `${site.otherOrigin}/player-data/player`, "POST");
    assert.equal(outside("GET", "/survey-config"), before);
    assert.equal(outside("POST", "/player-data/player"), posted);
    await sweep.close();
  } finally {
    setRunScope(null);
    setFixedReads(null);
    await browser.close();
  }
});

test("the reading player of another party gets its sound in a session and in the sweep; its download, the window that keeps the text and a run with a login stay held back", async () => {
  // The rule as loep ships it, on the other name of the fixture server: no test asks the real service.
  const shipped = loadFixedReads().find((rule) => rule.id === "readspeaker-listen")!;
  setFixedReads([{ ...shipped, origin: site.otherOrigin }]);
  const asked = (): number => outside("POST", "/cgi-bin/rsent");
  const kept = (): number => outside("POST", "/enterprise/iframeproxy.php");
  const daemon = await Daemon.create(run, await scopeForRun(run, {}), { navigationDelayMs: 0, secondBrowsers: false });
  const loep = (command: string, ...args: string[]) => daemon.handle({ op: "command", session: "main", command, args, options: {} });
  const press = async (name: string) => {
    const found = ((await loep("find", name)).print as { found: string[] }).found;
    return loep("click", found[0]!.split(" ")[0]!);
  };
  const says = async (text: string): Promise<number> => ((await loep("find", text)).print as { found?: string[] }).found?.length ?? 0;
  const browser = await launchBrowser();
  try {
    await daemon.handle({ op: "start", session: "main" });
    await loep("open", READER);
    const listened = await press("Lees voor");
    assert.deepEqual(listened.print.read, [`POST ${site.otherOrigin}/cgi-bin/rsent?logid=1 (leesverzoek readspeaker-listen)`], JSON.stringify(listened.print));
    assert.equal(await says("Voorlezen gestart: 3000 bytes"), 1, "the player read all its sound");
    assert.deepEqual([asked(), kept()], [1, 0]);

    // The service may send the browser on to another host, where the sound is: a read, as any GET of the page.
    await loep("open", `${READER}?logid=2`);
    await press("Lees voor");
    assert.equal(await says("Voorlezen gestart: 2000 bytes"), 1, "the player followed to the server with the sound");
    assert.deepEqual([asked(), kept()], [2, 0]);

    await loep("open", READER);
    const saved = await press("Geluid downloaden");
    assert.match(JSON.stringify(saved.print.blocked), /cgi-bin\/rsent/);
    assert.equal(await says("Er ging iets mis met voorlezen"), 1);
    assert.deepEqual([asked(), kept()], [2, 0], "neither the download nor the window that keeps the text was sent anything");

    const sweepOnce = async (button: string): Promise<string> => {
      const context = await newContext(browser, { writes: null, runDir: run });
      const page = await context.newPage();
      await loadPage(page, `${site.origin}${READER}`);
      await page.click(button);
      await page.waitForFunction(() => document.getElementById("speler")!.textContent !== "");
      await settlePage(page);
      const said = (await page.textContent("#speler"))!;
      await context.close();
      return said;
    };
    setRunScope(run);
    assert.equal(await sweepOnce("#lees"), "Voorlezen gestart: 3000 bytes");
    assert.equal(await sweepOnce("#download"), "Er ging iets mis met voorlezen");
    assert.deepEqual([asked(), kept()], [3, 0]);

    // With a login the text of the page may be a text only that person may read.
    writeFileSync(join(run, LOGIN_SESSION_FILE), "{}");
    assert.equal(await sweepOnce("#lees"), "Er ging iets mis met voorlezen");
    await loep("open", READER);
    const behind = await press("Lees voor");
    assert.equal(behind.print.read, undefined);
    assert.match(JSON.stringify(behind.print.blocked), /cgi-bin\/rsent/);
    assert.deepEqual([asked(), kept()], [3, 0], "nothing left in a run with a login");
  } finally {
    rmSync(join(run, LOGIN_SESSION_FILE), { force: true });
    setRunScope(null);
    setFixedReads(null);
    await browser.close();
    await daemon.close();
  }
});

test("a site on IPROX gets the player of its video from itself in a session and in the sweep; every other order at that address stays held back", async () => {
  // The rules as loep ships them: this one holds on the site of the run, so the fixture server needs no rule of its own.
  setFixedReads(null);
  const order = "ids=4711&dynamic=true&cookieSafe=&height=&method=retrieve&AppIdt=00004600&xdl=MediaWidgetManager&xsl=MediaWidgetManager";
  const narrow = order.replace("&height=", "&width=560&height=");
  const from = site.requests.length;
  const orders = (): (string | undefined)[] => site.requests.slice(from).filter((request) => request.method === "POST" && request.path.startsWith("/aspx/")).map((request) => request.body);
  const other = ["soorten", "dubbel", "query", "opslaan"];
  const browser = await launchBrowser();
  const sweepOnce = async (origin: string): Promise<number> => {
    const context = await newContext(browser, { writes: null, runDir: run });
    const page = await context.newPage();
    await loadPage(page, `${origin}/iprox-video.html`);
    await settlePage(page);
    for (const id of other) {
      await page.click(`#${id}`);
      await page.waitForFunction((name) => document.getElementById("antwoord")!.textContent === `${name}: tegengehouden`, id);
    }
    await page.click("#smal");
    await page.waitForFunction(() => /^smal: /.test(document.getElementById("antwoord")!.textContent!));
    const players = await page.locator("#Mwt_4711 iframe").count();
    await context.close();
    return players;
  };
  const daemon = await Daemon.create(run, await scopeForRun(run, {}), { navigationDelayMs: 0, secondBrowsers: false });
  const strict = await Daemon.create(run, await scopeForRun(run, { strict: true }), { navigationDelayMs: 0, secondBrowsers: false });
  try {
    setRunScope(run);
    setRunReads([], undefined, fixedReadsLog(run, "collect"));
    assert.equal(await sweepOnce(site.origin), 1, "the player is on the page in the sweep");
    assert.deepEqual(orders(), [order, narrow], "only the questions for the player reached the site, with and without a width");
    assert.deepEqual(fixedReadsUsed([fixedReadsOfSweep(run)]).map((rule) => rule.id), ["iprox-mediawidget"]);
    assert.equal(await sweepOnce(site.otherOrigin), 0, "the same request to a host that is not the site of the run is not covered");
    assert.deepEqual(orders(), [order, narrow]);

    const loep = (on: Daemon, command: string, ...args: string[]) => on.handle({ op: "command", session: "main", command, args, options: {} });
    await daemon.handle({ op: "start", session: "main" });
    const opened = await loep(daemon, "open", "/iprox-video.html");
    assert.deepEqual(opened.print.read, [`POST ${site.origin}/aspx/read.aspx (leesverzoek iprox-mediawidget)`], JSON.stringify(opened.print));
    assert.ok((opened.print.blocked as string[]).some((line) => line.includes("/aspx/read.aspx")), "the console of the editors stays held back");
    assert.equal(((await loep(daemon, "find", "tag:iframe")).print as { found?: string[] }).found?.length, 1, "the player is on the page in a session");
    for (const name of ["Soorten media", "Dubbele opdracht", "Opdracht in de query", "Video opslaan"]) {
      const found = ((await loep(daemon, "find", name)).print as { found: string[] }).found;
      const pressed = await loep(daemon, "click", found[0]!.split(" ")[0]!);
      assert.equal(pressed.print.read, undefined, name);
      assert.match(JSON.stringify(pressed.print.blocked), /\/aspx\/(read|post)\.aspx/, name);
    }
    assert.deepEqual(orders(), [order, narrow, order]);

    await strict.handle({ op: "start", session: "main" });
    assert.equal((await loep(strict, "open", "/iprox-video.html")).print.read, undefined, "a strict session asks nothing with a POST");
    assert.deepEqual(orders(), [order, narrow, order]);
  } finally {
    setRunScope(null);
    setRunReads([], undefined, null);
    rmSync(join(run, READS_FIXED_LOG), { force: true });
    await strict.close();
    await daemon.close();
    await browser.close();
  }
});
