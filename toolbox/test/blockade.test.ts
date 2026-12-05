import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { launchBrowser, loadPage, newContext, spaceNavigations } from "../src/browser/session.ts";
import { Blockade, BLOCKADES_FILE, blockadesNl, endOf, FAILURE_PAUSE_SECONDS, isLasting, LONGEST_FAILURE_PAUSE_SECONDS, LONGEST_RETRY_AFTER_SECONDS, MAX_FAILED_NAVIGATIONS, MAX_REFUSAL_PAUSES, MAX_REFUSED_NAVIGATIONS, OriginBlocked, readBlockades, REFUSAL_PAGE_BYTES, refusedRunNl, RELAPSE_SECONDS, retryAfterSeconds, runBlockade, setRunBlockade, SHORT_RETRY_AFTER_SECONDS, siteGivenUpNl, siteRefusalNl, TOO_MANY_BUDGET_SECONDS, TOO_MANY_PAUSE_SECONDS, type BlockadeEntry } from "../src/session/blockade.ts";
import { writeManifest } from "../src/lib/manifest.ts";
import { runSlowedBy429, SLOW_AFTER_429_MS, SLOWED_FILE, slowedAfter429Nl } from "../src/lib/pace.ts";
import { Daemon } from "../src/session/daemon.ts";
import { Politeness, watchNotLoaded, type NotLoaded } from "../src/session/safety.ts";
import type { Observation } from "../src/session/observations.ts";
import { VOICEOVER_FOR_TESTS } from "../src/session/voiceover-command.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";

let site: FixtureServer;
const runs: string[] = [];

before(async () => {
  site = await startServer();
});

after(async () => {
  await site.close();
  for (const dir of runs) rmSync(dir, { recursive: true, force: true });
});

function newRun(): string {
  const dir = mkdtempSync(join(tmpdir(), "loep-blockade-"));
  runs.push(dir);
  return dir;
}

/** A session process for a site on two origins: the fixture site, and the same server under another name. */
async function daemonFor(run: string): Promise<{ daemon: Daemon; loep: (command: string, ...args: string[]) => Promise<{ ok: boolean; print: Record<string, unknown> }> }> {
  const daemon = await Daemon.create(run, { hosts: [new URL(site.origin).host, new URL(site.otherOrigin).host], baseUrl: `${site.origin}/`, strict: false }, { navigationDelayMs: 0, secondBrowsers: false });
  await daemon.handle({ op: "start", session: "main" });
  return { daemon, loep: (command, ...args) => daemon.handle({ op: "command", session: "main", command, args, options: {} }) };
}

const observation = (run: string, id: string): Observation => JSON.parse(readFileSync(join(run, "observations", "main", `${id.slice(-4)}.json`), "utf8")) as Observation;
const reached = (path: string): number => site.requests.filter((request) => request.path === path).length;

test("after the pauses a 429 are spent the session process asks that origin nothing more for the rest of the run, says so, and a new process keeps to it", async () => {
  const run = newRun();
  // This run already waited out the pauses of an hour after 429s of this origin: the next page that gets 429 gives it up.
  const start = Date.now() - 7_200_000;
  const waited: BlockadeEntry[] = [300, 600, 1200, 1500].map((seconds, index) => ({ origin: site.origin, reason: "429", at: new Date(start + index * 1000).toISOString(), until: new Date(start + index * 1000 + seconds * 1000).toISOString(), url: `${site.origin}/x` }));
  writeFileSync(join(run, BLOCKADES_FILE), JSON.stringify({ origins: waited }));
  const { daemon, loep } = await daemonFor(run);
  try {
    const answered = await loep("open", "/too-many");
    assert.equal(answered.print.status, 429);
    assert.match(answered.print.blockade as string, new RegExp(`^${site.origin.replace(/[.]/g, "\\.")} antwoordde om \\d\\d:\\d\\d met 429 \\(te veel verzoeken\\), ook nog na pauzes van samen een uur; loep vraagt daar de rest van de run niets meer \\(blockades\\.json in de run\\)\\. Schrijf .*"niet bereikbaar: <adres>, `));
    assert.deepEqual(observation(run, answered.print.id as string).blockades!.map((entry) => [entry.origin, entry.reason, entry.until]), [[site.origin, "429", null]]);
    // The next page of that origin is not asked for at all.
    const before = site.requests.length;
    const refused = await loep("open", "/form.html");
    assert.equal(refused.ok, false);
    assert.match(refused.print.error as string, /\/form\.html is niet opgevraagd: .*met 429/);
    assert.match(refused.print.blockade as string, /met 429/);
    assert.deepEqual(observation(run, refused.print.id as string).blocked.map((entry) => entry.kind), ["blockade"]);
    // Nor what a page of another origin asks of it.
    assert.equal((await loep("open", `${site.otherOrigin}/`)).ok, true);
    assert.equal(site.requests.length - before, site.requests.slice(before).filter((request) => request.host === "localhost").length, "nothing more reached 127.0.0.1");
    assert.deepEqual(readBlockades(run).map((entry) => [entry.reason, entry.until === null]), [["429", false], ["429", false], ["429", false], ["429", false], ["429", true]]);
  } finally {
    await daemon.close();
  }
  // A new session process reads the run and goes on refusing.
  const again = await daemonFor(run);
  try {
    const count = reached("/");
    const refused = await again.loep("open", "/");
    assert.equal(refused.ok, false);
    assert.equal(reached("/"), count);
  } finally {
    await again.daemon.close();
  }
  // Evaluate names it among the limitations, and with it the report.
  assert.match(blockadesNl(run)[0]!, new RegExp(`^${site.origin.replace(/[.]/g, "\\.")} heeft verzoeken van het onderzoek geweigerd: de site antwoordde met 429 \\(te veel verzoeken\\), ook nog na pauzes van samen een uur, voor het laatst op \\d{4}-\\d\\d-\\d\\d om \\d\\d:\\d\\d\\. Daarna is daar niets meer gevraagd`));
});

test("a short Retry-After is waited out: the origin is refused until then and asked again after", async () => {
  const run = newRun();
  const { daemon, loep } = await daemonFor(run);
  try {
    const answered = await loep("open", "/too-many?retry=1");
    // The page is asked once, the site says it may come back after a second, and the origin is refused until then.
    assert.match(answered.print.blockade as string, /loep vraagt daar niets tot \d\d:\d\d:\d\d, omdat de site om minder verkeer vroeg\. Doe dit daarna opnieuw/);
    assert.equal((await loep("open", "/")).ok, false);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal((await loep("open", "/")).ok, true);
    assert.deepEqual(blockadesNl(run), [`${site.origin} antwoordde één keer met 429 (te veel verzoeken); het onderzoek wachtte dan een pauze af en vroeg het daarna opnieuw. Wat in die tijd niet kon worden gemeten, staat bij het criterium als niet bereikbaar.`]);
  } finally {
    await daemon.close();
  }
});

test("media and voiceover fetch nothing from a blocked origin outside the browser either, and say why", async () => {
  const run = newRun();
  const { daemon, loep } = await daemonFor(run);
  VOICEOVER_FOR_TESTS.guest = { state: async () => "running", boot: async () => undefined, halt: async () => undefined, exec: async () => "" };
  try {
    assert.equal((await loep("open", "/media.html")).ok, true);
    const film = String((((await loep("find", "css:#film")).print.found as string[]) ?? [])[0]).split(" ")[0]!;
    // Another process notes a 429 of the site while the page is open: the file, the subtitles and the page are not asked for.
    new Blockade(run).tooMany(`${site.origin}/x`, undefined);
    const count = site.requests.length;
    const listened = await daemon.handle({ op: "command", session: "main", command: "media", args: [film], options: { listen: true, wait: true } });
    assert.match(listened.print.blockade as string, /met 429/);
    assert.deepEqual(
      observation(run, listened.print.id as string).blocked.map((entry) => [entry.kind, entry.resourceType]),
      [["blockade", "texttrack"], ["blockade", "media"]],
    );
    const read = await loep("voiceover");
    assert.equal(read.ok, false);
    assert.match(read.print.error as string, /^de pagina kon niet worden opgehaald: .*\/media\.html is niet opgevraagd: .*met 429/);
    assert.equal(site.requests.length, count, "nothing more reached the site");
  } finally {
    VOICEOVER_FOR_TESTS.guest = null;
    await daemon.close();
  }
});

test(`after ${MAX_FAILED_NAVIGATIONS} failed navigations to one origin while another loads meanwhile, that origin is left alone for a pause`, async () => {
  const run = newRun();
  const { daemon, loep } = await daemonFor(run);
  try {
    assert.equal((await loep("open", "/drop")).ok, false);
    // Another origin loads while the first one fails: it is that origin, not the whole site.
    assert.equal((await loep("open", `${site.otherOrigin}/`)).ok, true);
    assert.equal((await loep("open", "/drop")).ok, false);
    const failed = await loep("open", "/drop");
    assert.match(failed.print.blockade as string, new RegExp(`^${MAX_FAILED_NAVIGATIONS} navigaties naar ${site.origin.replace(/[.]/g, "\\.")} op rij mislukten`));
    assert.deepEqual(readBlockades(run).map((entry) => entry.reason), ["failures"]);
    const count = reached("/");
    assert.equal((await loep("open", "/")).ok, false);
    assert.equal(reached("/"), count);
  } finally {
    await daemon.close();
  }
});

test(`after ${MAX_FAILED_NAVIGATIONS} failed navigations while nothing else of the site loads, the session process notes an outage, tells the agent to stop, and asks the site nothing during the pause`, async () => {
  const run = newRun();
  const { daemon, loep } = await daemonFor(run);
  try {
    for (let attempt = 1; attempt < MAX_FAILED_NAVIGATIONS; attempt++) assert.equal((await loep("open", "/drop")).print.blockade, undefined);
    const failed = await loep("open", "/drop");
    assert.match(failed.print.blockade as string, new RegExp(`^storing van de site: ${site.origin.replace(/[.]/g, "\\.")} antwoordt niet, ${MAX_FAILED_NAVIGATIONS} navigaties op rij kregen geen antwoord of geen verbinding \\(de laatste om \\d\\d:\\d\\d\\) en in die tijd laadde niets anders van de site\\. Loep vraagt de site niets tot \\d\\d:\\d\\d:\\d\\d en kijkt dan met één bezoek in de browser of ze terug is\\. Dit is geen "niet bereikbaar"`));
    assert.match(failed.print.blockade as string, /stop je sessie en antwoord alleen met "storing van de site"/);
    const [entry] = readBlockades(run);
    assert.deepEqual([entry!.reason, Date.parse(entry!.until!) - Date.parse(entry!.at)], ["outage", FAILURE_PAUSE_SECONDS * 1000]);
    // The next page is not asked for: the agent hears why, and not a failed navigation it has to explain.
    const count = site.requests.length;
    const refused = await loep("open", "/form.html");
    assert.equal(refused.ok, false);
    assert.match(refused.print.error as string, /\/form\.html is niet opgevraagd: storing van de site: /);
    assert.match(refused.print.blockade as string, /^storing van de site: /);
    assert.equal(site.requests.length, count, "nothing reached the site");
  } finally {
    await daemon.close();
  }
  assert.match(blockadesNl(run)[0]!, new RegExp(`^${site.origin.replace(/[.]/g, "\\.")} had een storing: de site antwoordde niet vanaf \\d{4}-\\d\\d-\\d\\d om \\d\\d:\\d\\d, en het onderzoek wachtte één keer een pauze af\\. In die tijd is daar niets gevraagd\\.$`));
});

test("after the pause of an outage one request asks whether the site is back: no answer pauses longer, an answer lets the sessions in again", async () => {
  // An outage an earlier process noted, whose pause is over.
  const over = (path: string): BlockadeEntry => ({ origin: site.origin, reason: "outage", at: new Date(Date.now() - 400_000).toISOString(), until: new Date(Date.now() - 100_000).toISOString(), url: `${site.origin}${path}` });
  const settled = async (run: string, done: (entries: BlockadeEntry[]) => boolean): Promise<BlockadeEntry[]> => {
    for (let tries = 0; tries < 100 && !done(readBlockades(run)); tries++) await new Promise((resolve) => setTimeout(resolve, 50));
    return readBlockades(run);
  };
  const down = newRun();
  writeFileSync(join(down, BLOCKADES_FILE), JSON.stringify({ origins: [over("/drop")] }));
  const first = await daemonFor(down);
  try {
    const drops = reached("/drop");
    const index = reached("/");
    const asked = await first.loep("open", "/");
    assert.match(asked.print.error as string, /De pauze is om: loep kijkt nu met één bezoek in de browser of de site terug is\. Wacht een minuut en doe dit dan opnieuw$/);
    const entries = await settled(down, (now) => now.length === 2);
    // No answer: the next pause is twice as long, and the agent that asks again hears it.
    assert.deepEqual([entries[1]!.reason, Date.parse(entries[1]!.until!) - Date.parse(entries[1]!.at)], ["outage", 2 * FAILURE_PAUSE_SECONDS * 1000]);
    assert.match((await first.loep("open", "/")).print.error as string, /vraagt de site niets tot \d\d:\d\d:\d\d en kijkt dan met één bezoek in de browser/);
    assert.equal(reached("/drop") - drops, 1, "one request asked whether the site is back");
    assert.equal(reached("/"), index, "no session asked the site");
  } finally {
    await first.daemon.close();
  }
  const up = newRun();
  writeFileSync(join(up, BLOCKADES_FILE), JSON.stringify({ origins: [over("/")] }));
  const second = await daemonFor(up);
  try {
    assert.equal((await second.loep("open", "/form.html")).ok, false);
    const [entry] = await settled(up, (now) => Boolean(now[0]?.back));
    assert.ok(entry!.back, "the site answered, and the run says when");
    assert.equal((await second.loep("open", "/form.html")).ok, true);
  } finally {
    await second.daemon.close();
  }
  assert.match(blockadesNl(up)[0]!, /; de site antwoordde weer om \d\d:\d\d, bij een bezoek in de browser\. In die tijd is daar niets gevraagd\.$/);
});

test("a navigation that loads resets the count, and Retry-After is read as seconds or as a date", () => {
  const run = newRun();
  let clock = Date.parse("2026-10-20T10:00:00Z");
  const blockade = new Blockade(run, () => clock);
  blockade.loaded("https://other.example.nl/");
  blockade.failed("https://www.example.nl/a");
  blockade.failed("https://www.example.nl/b");
  blockade.loaded("https://www.example.nl/c");
  blockade.failed("https://www.example.nl/d");
  blockade.failed("https://www.example.nl/e");
  assert.equal(blockade.refuses("https://www.example.nl/"), null);
  blockade.failed("wss://www.example.nl/socket");
  // A socket counts with its https twin.
  assert.equal(blockade.refuses("https://www.example.nl/f")?.reason, "failures");
  assert.equal(blockade.refuses("wss://www.example.nl/other")?.reason, "failures");
  assert.equal(blockade.refuses("https://other.example.nl/"), null);
  assert.equal(retryAfterSeconds("30", clock), 30);
  assert.equal(retryAfterSeconds(new Date(clock + 45_000).toUTCString(), clock), 45);
  assert.equal(retryAfterSeconds("morgen", clock), null);
  assert.equal(retryAfterSeconds(undefined, clock), null);
  // A Retry-After of a quarter of a day is not waited out: the doubling starts at five minutes.
  blockade.tooMany("https://api.example.nl/x", "3600");
  assert.equal(blockade.refuses("https://api.example.nl/y")?.until, new Date(clock + TOO_MANY_PAUSE_SECONDS * 1000).toISOString());
  // A quarter of an hour is a pause the run takes as the site asks it; a second more goes through the doubling.
  blockade.tooMany("https://long.example.nl/x", String(LONGEST_RETRY_AFTER_SECONDS));
  assert.equal(blockade.refuses("https://long.example.nl/y")?.until, new Date(clock + LONGEST_RETRY_AFTER_SECONDS * 1000).toISOString());
  blockade.tooMany("https://longer.example.nl/x", String(LONGEST_RETRY_AFTER_SECONDS + 1));
  assert.equal(blockade.refuses("https://longer.example.nl/y")?.until, new Date(clock + TOO_MANY_PAUSE_SECONDS * 1000).toISOString());
  blockade.tooMany("https://cdn.example.nl/x", "10");
  assert.equal(blockade.refuses("https://cdn.example.nl/y")?.until, new Date(clock + 10_000).toISOString());
  clock += 11_000;
  assert.equal(blockade.refuses("https://cdn.example.nl/y"), null);
  const stored = JSON.parse(readFileSync(join(run, BLOCKADES_FILE), "utf8")) as { origins: BlockadeEntry[] };
  assert.deepEqual(stored.origins.map((entry) => `${entry.origin} ${entry.reason}`), ["https://www.example.nl failures", "https://api.example.nl 429", "https://long.example.nl 429", "https://longer.example.nl 429", "https://cdn.example.nl 429"]);
  // A file that cannot be read blocks nothing.
  writeFileSync(join(run, BLOCKADES_FILE), "{");
  assert.deepEqual(readBlockades(run), []);
  assert.equal(existsSync(join(newRun(), BLOCKADES_FILE)), false);
});

test("a firewall that refuses two addresses of an origin that served pages is a blockade; one refusal, an origin that never served, and a full 403 page are not", () => {
  const run = newRun();
  const clock = Date.now();
  const blockade = new Blockade(run, () => clock);
  const shortPage = { "content-type": "text/html; charset=utf-8", "content-length": "480" };
  const fullPage = { "content-type": "text/html; charset=utf-8", "content-length": String(REFUSAL_PAGE_BYTES + 1) };
  blockade.loaded("https://www.example.nl/");
  // One address refused, also when it is asked twice: a page can be honestly forbidden.
  blockade.refusedNavigation("https://www.example.nl/verboden", 403, shortPage);
  blockade.refusedNavigation("https://www.example.nl/verboden", 403, shortPage);
  assert.equal(blockade.refuses("https://www.example.nl/"), null);
  // An origin that never served a page: it may ask for a login, and no firewall took pages away there.
  blockade.refusedNavigation("https://login.example.nl/a", 403, shortPage);
  blockade.refusedNavigation("https://login.example.nl/b", 403, shortPage);
  assert.equal(blockade.refuses("https://login.example.nl/"), null);
  // A full page with 403 is a page of the site, not a refusal page of a firewall.
  blockade.loaded("https://leden.example.nl/");
  blockade.refusedNavigation("https://leden.example.nl/a", 403, fullPage);
  blockade.refusedNavigation("https://leden.example.nl/b", 403, fullPage);
  assert.equal(blockade.refuses("https://leden.example.nl/"), null);
  // A login challenge is the site asking for credentials, not a firewall that refuses the visitor.
  const challenge = { ...shortPage, "www-authenticate": 'Basic realm="leden"' };
  blockade.loaded("https://leden.example.nl/");
  blockade.refusedNavigation("https://leden.example.nl/c", 401, challenge);
  blockade.refusedNavigation("https://leden.example.nl/d", 401, challenge);
  assert.equal(blockade.refuses("https://leden.example.nl/"), null);
  // Two addresses refused after the origin served pages: a blockade with a pause, and the status is kept.
  blockade.loaded("https://www.example.nl/weer");
  blockade.refusedNavigation("https://www.example.nl/a", 401, shortPage);
  blockade.refusedNavigation("https://www.example.nl/b", 403, shortPage);
  const entry = blockade.refuses("https://www.example.nl/c")!;
  assert.equal(entry.reason, "refused");
  assert.equal(entry.status, 403);
  assert.equal(entry.until, new Date(clock + FAILURE_PAUSE_SECONDS * 1000).toISOString());
  assert.equal(isLasting(entry), false, "a refusal pauses and is not given up");
  assert.match(new OriginBlocked("https://www.example.nl/c", entry).message, /is niet opgevraagd: 2 navigaties naar https:\/\/www\.example\.nl op rij werden geweigerd met 403 .*De site weigert deze run: loep vraagt de site niets tot /);
  assert.match(refusedRunNl(entry), /^de site weigert deze run: https:\/\/www\.example\.nl antwoordde op \d{4}-\d\d-\d\d om \d\d:\d\d op 2 navigaties op rij met 403/);
  // A 403 of a non-page, such as a protected file, is no refusal page either.
  blockade.loaded("https://bestanden.example.nl/");
  blockade.refusedNavigation("https://bestanden.example.nl/a.pdf", 403, { "content-type": "application/pdf", "content-length": "900" });
  blockade.refusedNavigation("https://bestanden.example.nl/b.pdf", 403, { "content-type": "application/pdf", "content-length": "900" });
  assert.equal(blockade.refuses("https://bestanden.example.nl/"), null);
  assert.match(blockadesNl(run)[0]!, /^https:\/\/www\.example\.nl weigerde één keer de verzoeken van het onderzoek met 403 \(een firewall of botfilter\)\. Wat in die tijd niet kon worden gemeten, staat bij het criterium als niet bereikbaar\.$/);
});

test("after the pause of a refusal one request asks whether the site allows again: still a 403 pauses longer, any other answer lets the sessions in", async () => {
  const run = newRun();
  let clock = Date.now();
  let allows = false;
  const probes: string[] = [];
  const blockade = new Blockade(run, () => clock, async () => false, async (url) => {
    probes.push(url);
    return allows;
  });
  const shortPage = { "content-type": "text/html; charset=utf-8", "content-length": "480" };
  blockade.loaded("https://www.example.nl/");
  blockade.refusedNavigation("https://www.example.nl/a", 403, shortPage);
  blockade.refusedNavigation("https://www.example.nl/b", 403, shortPage);
  const first = blockade.refuses("https://www.example.nl/c")!;
  assert.deepEqual(probes, [], "no request during the pause");
  clock = endOf(first)! + 1;
  // Still a 403: the pause doubles, and every request stays refused.
  const [second] = await blockade.refusals();
  assert.equal(second!.reason, "refused");
  assert.equal(Date.parse(second!.until!) - Date.parse(second!.at), 2 * FAILURE_PAUSE_SECONDS * 1000);
  assert.deepEqual(probes, ["https://www.example.nl/"], "one request asks a page the origin served, not the address that refused");
  // The site allows the run again: an answer that is no refusal ends it, also for a new process.
  allows = true;
  clock = endOf(second!)! + 1;
  assert.deepEqual(await blockade.refusals(), []);
  assert.equal(blockade.refuses("https://www.example.nl/c"), null);
  assert.ok(readBlockades(run).at(-1)!.back);
  const later = new Blockade(run, () => clock, async () => false, async () => false);
  assert.deepEqual(await later.refusals(), []);
  assert.equal(later.refuses("https://www.example.nl/c"), null);
  assert.match(blockadesNl(run)[0]!, /^https:\/\/www\.example\.nl weigerde 2 keer de verzoeken van het onderzoek met 403 \(een firewall of botfilter\); de site liet ze om \d\d:\d\d weer toe\./);
});

test("without a content-length the body decides: a full 403 page served chunked is no firewall page, a short one is", async () => {
  const run = newRun();
  const blockade = new Blockade(run);
  const chunked = { "content-type": "text/html; charset=utf-8" };
  const big = async (): Promise<number> => REFUSAL_PAGE_BYTES + 1;
  blockade.loaded("https://www.example.nl/");
  blockade.refusedNavigation("https://www.example.nl/a", 403, chunked, big);
  blockade.refusedNavigation("https://www.example.nl/b", 403, chunked, big);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(readBlockades(run), [], "a full page without a length is no refusal page");
  const short = async (): Promise<number> => 480;
  blockade.refusedNavigation("https://www.example.nl/c", 401, chunked, short);
  blockade.refusedNavigation("https://www.example.nl/d", 403, chunked, short);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(readBlockades(run).map((entry) => [entry.reason, entry.status]), [["refused", 403]]);
});

test("a run with a login probes the page the person logged in on, and says the refusal can be a session that ran out", async () => {
  const run = newRun();
  const landing = "https://www.example.nl/mijn";
  writeFileSync(join(run, "manifest.json"), JSON.stringify({ login: { origin: "https://www.example.nl", loginUrl: "https://www.example.nl/inloggen", landingUrl: landing, role: "test", loggedInAt: new Date().toISOString() } }));
  let clock = Date.now();
  const probes: string[] = [];
  const blockade = new Blockade(run, () => clock, async () => false, async (url) => {
    probes.push(url);
    return true;
  });
  const shortPage = { "content-type": "text/html; charset=utf-8", "content-length": "480" };
  blockade.loaded("https://www.example.nl/");
  blockade.refusedNavigation("https://www.example.nl/mijn/a", 403, shortPage);
  blockade.refusedNavigation("https://www.example.nl/mijn/b", 401, shortPage);
  const entry = blockade.refuses("https://www.example.nl/")!;
  assert.equal(entry.withLogin, true);
  assert.equal(entry.probeUrl, landing);
  assert.match(refusedRunNl(entry), /De run werkt met een inlog, dus dit kan ook een inlogsessie zijn die verlopen is; laat een mens opnieuw inloggen met loep audit login/);
  clock = endOf(entry)! + 1;
  // The page the person logged in on allows the run again: the session speaks for the member pages, so the refusal ends.
  assert.deepEqual(await blockade.refusals(), []);
  assert.deepEqual(probes, [landing]);
  assert.ok(readBlockades(run).at(-1)!.back);
});

test("a new login after a login screen that answered 401 asks the site at once, and the pauses of the old session count no longer", async () => {
  const run = newRun();
  const originUrl = "https://www.example.nl";
  const landing = `${originUrl}/mijn`;
  const manifest = (loggedInAt: string): string => JSON.stringify({ login: { origin: originUrl, loginUrl: `${originUrl}/inloggen`, landingUrl: landing, role: "test", loggedInAt } });
  const oldLogin = new Date(Date.now() - 3_600_000).toISOString();
  writeFileSync(join(run, "manifest.json"), manifest(oldLogin));
  const shortPage = { "content-type": "text/html; charset=utf-8", "content-length": "480" };
  let clock = Date.now();
  let allows = false;
  const probes: string[] = [];
  const blockade = new Blockade(run, () => clock, async () => false, async (url) => {
    probes.push(url);
    return allows;
  });
  blockade.loaded(`${originUrl}/`);
  // The session ran out: the login screen and the member pages answer 401 with a short page.
  blockade.refusedNavigation(`${originUrl}/mijn/aanvragen`, 401, shortPage);
  blockade.refusedNavigation(`${originUrl}/mijn/gegevens`, 401, shortPage);
  const paused = blockade.refuses(`${originUrl}/`)!;
  assert.equal(paused.withLogin, true);
  assert.notEqual(paused.until, null);
  assert.deepEqual(probes, [], "a pause that still runs is not asked about");

  // A person logs in again while the pause runs: the site is asked at once, and the answer is no at first.
  clock += 10_000;
  writeFileSync(join(run, "manifest.json"), manifest(new Date(clock + 1000).toISOString()));
  const still = await blockade.refusals();
  assert.deepEqual(probes, [landing], "the question goes to the page the person logged in on");
  assert.equal(still.length, 1, "the site does not allow the run yet");
  assert.ok(Date.parse(still[0]!.at) > Date.parse(paused.at), "a new pause, not the one from before the login");

  // The second login does allow it: the refusal ends at once, also before its pause is over.
  allows = true;
  clock += 1000;
  writeFileSync(join(run, "manifest.json"), manifest(new Date(clock + 2000).toISOString()));
  assert.deepEqual(await blockade.refusals(), []);
  assert.deepEqual(probes, [landing, landing]);
  assert.ok(readBlockades(run).at(-1)!.back);
});

test("a new login also ends a refusal loep had given up on, and the pauses from before it no longer lead to giving up", async () => {
  const run = newRun();
  const originUrl = "https://www.example.nl";
  const landing = `${originUrl}/mijn`;
  const manifest = (loggedInAt: string): string => JSON.stringify({ login: { origin: originUrl, loginUrl: `${originUrl}/inloggen`, landingUrl: landing, role: "test", loggedInAt } });
  const start = Date.now() - 3_600_000;
  const oldLogin = new Date(start - 60_000).toISOString();
  writeFileSync(join(run, "manifest.json"), manifest(oldLogin));
  const earlier = Array.from({ length: MAX_REFUSAL_PAUSES }, (_, index) => ({ origin: originUrl, reason: "refused" as const, at: new Date(start + index * 1000).toISOString(), until: new Date(start + index * 1000 + 300_000).toISOString(), url: `${originUrl}/verboden/${index}`, status: 403, back: new Date(start + index * 1000 + 240_000).toISOString() }));
  writeFileSync(join(run, BLOCKADES_FILE), JSON.stringify({ origins: earlier }));
  const clock = Date.now();
  const old = new Blockade(run, () => clock, async () => false, async () => true);
  old.loaded(`${originUrl}/`);
  old.refusedNavigation(`${originUrl}/a`, 403, { "content-type": "text/html", "content-length": "480" });
  old.refusedNavigation(`${originUrl}/b`, 403, { "content-type": "text/html", "content-length": "480" });
  // The old session's pauses are spent: without a new login this refusal would be the last.
  assert.equal(isLasting(old.refuses(`${originUrl}/`)!), true, "the pauses of the old session count");
  assert.notEqual(siteGivenUpNl(run), null);
  // A person logs in again: the site allows the run, so the refusal goes, also though loep had given up on it.
  writeFileSync(join(run, "manifest.json"), manifest(new Date(clock + 1000).toISOString()));
  assert.deepEqual(await old.refusals(), []);
  assert.equal(siteGivenUpNl(run), null);
  // And the pauses of the old session count no longer: a new refusal gets a pause, not the end of the run.
  const fresh = new Blockade(run, () => clock, async () => false, async () => false);
  fresh.loaded(`${originUrl}/`);
  fresh.refusedNavigation(`${originUrl}/c`, 403, { "content-type": "text/html", "content-length": "480" });
  fresh.refusedNavigation(`${originUrl}/d`, 403, { "content-type": "text/html", "content-length": "480" });
  const next = fresh.refuses(`${originUrl}/`)!;
  assert.notEqual(next.until, null, "a new episode starts its own pauses");
  assert.equal(isLasting(next), false);
});

test("a refusal that keeps coming back is paused a few times and then left alone for the rest of the run, so the run can end", async () => {
  const run = newRun();
  const start = Date.now() - 600_000;
  const earlier = Array.from({ length: MAX_REFUSAL_PAUSES }, (_, index) => ({ origin: "https://www.example.nl", reason: "refused" as const, at: new Date(start + index * 1000).toISOString(), until: new Date(start + index * 1000 + 300_000).toISOString(), url: `https://www.example.nl/verboden/${index}`, status: 403, back: new Date(start + index * 1000 + 240_000).toISOString() }));
  writeFileSync(join(run, BLOCKADES_FILE), JSON.stringify({ origins: earlier }));
  const blockade = new Blockade(run);
  const shortPage = { "content-type": "text/html; charset=utf-8", "content-length": "480" };
  blockade.loaded("https://www.example.nl/");
  blockade.refusedNavigation("https://www.example.nl/a", 403, shortPage);
  blockade.refusedNavigation("https://www.example.nl/b", 403, shortPage);
  const entry = blockade.refuses("https://www.example.nl/")!;
  assert.equal(entry.reason, "refused");
  assert.equal(entry.until, null);
  assert.equal(isLasting(entry), true, "after these pauses the origin is left alone");
  assert.match(blockadesNl(run)[0]!, /^de site weigert deze run: https:\/\/www\.example\.nl antwoordde op .* Daarna is daar niets meer gevraagd/);
  // A lasting refusal is not asked about again, so the site is left in peace. It is said apart from a pause:
  // the workflow ends the run for it instead of waiting for a site that will not allow again.
  assert.equal(await siteRefusalNl(run), null);
  assert.match(siteGivenUpNl(run)!, new RegExp(`^de site weigert deze run: https:\\/\\/www\\.example\\.nl weigert sinds \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d de verzoeken van het onderzoek met 403 \\(een firewall of botfilter\\)\\. loep heeft na ${MAX_REFUSAL_PAUSES} pauzes opgegeven: .* de run kan hier niet verder$`));
});

test("a lasting refusal the site allowed again after a new login is no longer given up, also in the report", () => {
  const run = newRun();
  writeFileSync(join(run, BLOCKADES_FILE), JSON.stringify({ origins: [{ origin: "https://www.example.nl", reason: "refused", at: "2026-10-20T10:00:00.000Z", until: null, url: "https://www.example.nl/verboden", status: 403, back: "2026-10-20T11:00:00.000Z" }] }));
  assert.equal(siteGivenUpNl(run), null, "the site allowed the run again, so nothing was given up");
  const lines = blockadesNl(run);
  assert.equal(lines.length, 1);
  assert.doesNotMatch(lines[0]!, /^de site weigert deze run/);
  assert.match(lines[0]!, /^https:\/\/www\.example\.nl weigerde één keer de verzoeken van het onderzoek met 403 \(een firewall of botfilter\); de site liet ze om \d\d:\d\d weer toe\. Wat in die tijd niet kon worden gemeten, staat bij het criterium als niet bereikbaar\.$/);
});

test("a lasting refusal that a newer refusal superseded is no longer given up, also in the report (#585)", () => {
  const run = newRun();
  writeFileSync(join(run, BLOCKADES_FILE), JSON.stringify({ origins: [
    { origin: "https://www.example.nl", reason: "refused", at: "2026-10-20T10:00:00.000Z", until: null, url: "https://www.example.nl/verboden", status: 403 },
    { origin: "https://www.example.nl", reason: "refused", at: "2026-10-20T10:30:00.000Z", until: "2026-10-20T10:35:00.000Z", url: "https://www.example.nl/ook-verboden", status: 403, back: "2026-10-20T10:34:00.000Z" },
  ] }));
  // The run asked the origin again after the lasting entry, and the site answered: the old entry no longer says it is given up.
  assert.equal(siteGivenUpNl(run), null);
  const lines = blockadesNl(run);
  assert.equal(lines.length, 1);
  assert.doesNotMatch(lines[0]!, /^de site weigert deze run/);
  assert.match(lines[0]!, /^https:\/\/www\.example\.nl weigerde 2 keer de verzoeken van het onderzoek met 403 \(een firewall of botfilter\); de site liet ze om \d\d:\d\d weer toe\. Wat in die tijd niet kon worden gemeten, staat bij het criterium als niet bereikbaar\.$/);
});

test("a login on another origin does not end a given-up refusal of this origin (#585)", async () => {
  const run = newRun();
  const clock = Date.now();
  writeFileSync(join(run, "manifest.json"), JSON.stringify({ login: { origin: "https://login.example.nl", loginUrl: "https://login.example.nl/inloggen", landingUrl: "https://login.example.nl/mijn", role: "test", loggedInAt: new Date(clock).toISOString() } }));
  writeFileSync(join(run, BLOCKADES_FILE), JSON.stringify({ origins: [{ origin: "https://www.example.nl", reason: "refused", at: new Date(clock - 60_000).toISOString(), until: null, url: "https://www.example.nl/verboden", status: 403 }] }));
  const probes: string[] = [];
  const blockade = new Blockade(run, () => clock, async (url) => { probes.push(url); return true; }, async (url) => { probes.push(url); return true; });
  assert.equal((await blockade.refusals()).length, 1, "the refusal still stands");
  assert.deepEqual(probes, [], "the login does not reach this origin, so the site is not asked again for it");
  assert.notEqual(siteGivenUpNl(run), null, "the origin is still given up");
});

test("a firewall that refuses two navigations mid-run is a blockade: the refused page is not measured, the agent hears it, and the site is asked nothing more", async () => {
  const run = newRun();
  const { daemon, loep } = await daemonFor(run);
  try {
    assert.equal((await loep("open", "/")).ok, true);
    // One forbidden address is no blockade: the page is reported as the site answered it.
    const one = await loep("open", "/denied/a");
    assert.equal(one.ok, true);
    assert.equal(one.print.status, 403);
    // The second address is: that page is no page, and the answer says why.
    const refused = await loep("open", "/denied/b");
    assert.equal(refused.ok, false);
    assert.match(refused.print.error as string, /\/denied\/b is niet opgevraagd: 2 navigaties naar .* werden geweigerd met 403 .*De site weigert deze run: /);
    assert.match(refused.print.blockade as string, /De site weigert deze run: /);
    const observed = observation(run, refused.print.id as string);
    assert.equal(observed.page, null, "a refused navigation is no page");
    assert.deepEqual(observed.blockades?.map((entry) => [entry.reason, entry.status]), [["refused", 403]]);
    // Every next page of that origin is refused without asking the site, and pending names the refusal.
    const count = site.requests.length;
    const next = await loep("open", "/form.html");
    assert.equal(next.ok, false);
    assert.match(next.print.error as string, /\/form\.html is niet opgevraagd: .*De site weigert deze run: /);
    assert.equal(site.requests.length, count, "nothing more reached the site");
    assert.match((await siteRefusalNl(run))!, new RegExp(`^de site weigert deze run: ${site.origin.replace(/[.]/g, "\\.")} weigert sinds \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d de verzoeken van het onderzoek met 403 \\(een firewall of botfilter\\)\\. loep vraagt de site niets tot \\d\\d:\\d\\d:\\d\\d en kijkt dan met één bezoek in de browser of ze terug is\\. Start geen agents en draai pending na die tijd opnieuw$`));
  } finally {
    await daemon.close();
  }
});

test("a full 403 page of a site that is already protected is no firewall, also when two addresses answer it", async () => {
  const run = newRun();
  const { daemon, loep } = await daemonFor(run);
  try {
    assert.equal((await loep("open", "/")).ok, true);
    // The site forbids two pages with a full page of its own: the pages are measured as what the site answered.
    assert.equal((await loep("open", "/forbidden/a")).print.status, 403);
    const second = await loep("open", "/forbidden/b");
    assert.equal(second.ok, true);
    assert.equal(second.print.status, 403);
    assert.equal(second.print.blockade, undefined);
    assert.deepEqual(readBlockades(run), []);
  } finally {
    await daemon.close();
  }
});

test("a full 403 page served without a content-length is no firewall page either", async () => {
  const run = newRun();
  const { daemon, loep } = await daemonFor(run);
  try {
    assert.equal((await loep("open", "/")).ok, true);
    // Chunked, as HTTP/2 or a proxy serves it: the body has to show that it is a full page of the site.
    assert.equal((await loep("open", "/chunked-denied/a")).print.status, 403);
    assert.equal((await loep("open", "/chunked-denied/b")).print.status, 403);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(readBlockades(run), []);
  } finally {
    await daemon.close();
  }
});

test("the sweep resets the refused count when a page of the origin loads, as a session does", async () => {
  const run = newRun();
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: `${site.origin}/`, origin: site.origin, pages: [] }));
  setRunBlockade(run);
  const browser = await launchBrowser();
  try {
    const page = await (await newContext(browser, { writes: null })).newPage();
    await loadPage(page, `${site.origin}/`);
    // One forbidden address, and then a page that loads: the count starts again, however far apart they are in a sweep.
    assert.equal((await loadPage(page, `${site.origin}/denied/a`)).status, 403);
    await loadPage(page, `${site.origin}/form.html`);
    assert.equal((await loadPage(page, `${site.origin}/denied/b`)).status, 403);
    assert.deepEqual(readBlockades(run).filter((entry) => entry.reason === "refused"), [], "one refusal since the last page is no firewall");
    // Two addresses without a page in between: the sweep sees the firewall and leaves the origin alone.
    await assert.rejects(loadPage(page, `${site.origin}/denied/c`), OriginBlocked);
    assert.deepEqual(readBlockades(run).map((entry) => [entry.reason, entry.status]), [["refused", 403]]);
  } finally {
    setRunBlockade(null);
    await browser.close();
  }
});

test("failed navigations pause an origin and do not give it up: the pause ends, doubles when it fails again, and an entry of an older run ends too", () => {
  const run = newRun();
  let clock = Date.parse("2026-10-21T09:23:00Z");
  const blockade = new Blockade(run, () => clock);
  blockade.loaded("https://other.example.nl/");
  // Another origin of the site loads meanwhile: it is this origin that fails, not the site.
  const failThrice = (): void => {
    for (let attempt = 0; attempt < MAX_FAILED_NAVIGATIONS; attempt++) {
      blockade.failed(`https://www.example.nl/${attempt}`);
      blockade.loaded("https://other.example.nl/");
    }
  };
  failThrice();
  const first = blockade.refuses("https://www.example.nl/")!;
  assert.equal(isLasting(first), false);
  assert.equal(first.until, new Date(clock + FAILURE_PAUSE_SECONDS * 1000).toISOString());
  assert.match(new OriginBlocked("https://www.example.nl/", first).message, /probeert het daarna opnieuw/);
  clock += FAILURE_PAUSE_SECONDS * 1000 + 1;
  assert.equal(blockade.refuses("https://www.example.nl/"), null);
  failThrice();
  assert.equal(blockade.refuses("https://www.example.nl/")!.until, new Date(clock + 2 * FAILURE_PAUSE_SECONDS * 1000).toISOString());
  for (let round = 0; round < 6; round++) {
    clock = endOf(blockade.refuses("https://www.example.nl/")!)! + 1;
    failThrice();
  }
  assert.equal(blockade.refuses("https://www.example.nl/")!.until, new Date(clock + LONGEST_FAILURE_PAUSE_SECONDS * 1000).toISOString());
  assert.match(blockadesNl(run)[0]!, /^https:\/\/www\.example\.nl antwoordde 8 keer niet op \d navigaties op rij; het onderzoek vroeg daar dan een tijd niets en ging daarna verder/);
  // An older run noted failures for the rest of the run: that entry ends one pause after it was noted.
  const old: BlockadeEntry = { origin: "https://www.example.nl", reason: "failures", at: "2026-10-21T09:23:28.286Z", until: null, url: "https://www.example.nl/contact" };
  assert.equal(endOf(old), Date.parse(old.at) + FAILURE_PAUSE_SECONDS * 1000);
  const older = newRun();
  writeFileSync(join(older, BLOCKADES_FILE), JSON.stringify({ origins: [old] }));
  const later = new Blockade(older, () => Date.parse(old.at) + FAILURE_PAUSE_SECONDS * 1000 + 1);
  assert.equal(later.refuses("https://www.example.nl/"), null);
});

test("a 429 without a Retry-After pauses and doubles, and gives the origin up only after an hour of pauses, and only when a page gets it", () => {
  const run = newRun();
  let clock = Date.parse("2026-11-28T19:53:00Z");
  const blockade = new Blockade(run, () => clock);
  // What one 429 does: the entry it leaves, after which the clock is past its pause.
  const answer = (url: string, navigation = true): BlockadeEntry => {
    blockade.tooMany(url, undefined, navigation);
    const entry = blockade.refuses(url)!;
    assert.equal(entry.reason, "429");
    if (entry.until !== null) clock = Date.parse(entry.until) + 1;
    return entry;
  };
  const pauseOf = (entry: BlockadeEntry): number | null => (entry.until === null ? null : (Date.parse(entry.until) - Date.parse(entry.at)) / 1000);
  // Five minutes, ten, twenty, and the rest of the hour; then a page is given up, and not before.
  const pauses = [0, 0, 0, 0].map(() => pauseOf(answer("https://www.example.nl/x")));
  assert.deepEqual(pauses, [TOO_MANY_PAUSE_SECONDS, 2 * TOO_MANY_PAUSE_SECONDS, 4 * TOO_MANY_PAUSE_SECONDS, TOO_MANY_BUDGET_SECONDS - 7 * TOO_MANY_PAUSE_SECONDS]);
  const givenUp = answer("https://www.example.nl/x");
  assert.equal(isLasting(givenUp), true);
  assert.match(new OriginBlocked("https://www.example.nl/", givenUp).message, /met 429 \(te veel verzoeken\), ook nog na pauzes van samen een uur; loep vraagt daar de rest van de run niets meer/);
  assert.match(blockadesNl(run)[0]!, /^https:\/\/www\.example\.nl heeft verzoeken van het onderzoek geweigerd: de site antwoordde met 429 \(te veel verzoeken\), ook nog na pauzes van samen een uur/);
  // A file of the site that gets it never ends the run: after the hour it keeps pausing, a minute a time.
  const file = [0, 0, 0, 0, 0].map(() => pauseOf(answer("https://cdn.example.nl/font.woff", false)));
  assert.deepEqual(file, [TOO_MANY_PAUSE_SECONDS, 2 * TOO_MANY_PAUSE_SECONDS, 4 * TOO_MANY_PAUSE_SECONDS, TOO_MANY_BUDGET_SECONDS - 7 * TOO_MANY_PAUSE_SECONDS, SHORT_RETRY_AFTER_SECONDS]);
  const again = answer("https://cdn.example.nl/font.woff", false);
  assert.equal(isLasting(again), false, "a file never gives the origin up");
  assert.equal(again.navigation, false, "the entry says it was a file, not a page");
  assert.equal(pauseOf(again), SHORT_RETRY_AFTER_SECONDS);
  // An entry of an older run, which gave up on the first 429 without a pause, claims no pauses in the report.
  const old: BlockadeEntry = { origin: "https://www.example.nl", reason: "429", at: "2026-11-28T18:53:00Z", until: null, url: "https://www.example.nl/x" };
  assert.match(refusedRunNl(old), /^https:\/\/www\.example\.nl heeft verzoeken van het onderzoek geweigerd: de site antwoordde met 429 \(te veel verzoeken\) op 2026-11-28 om \d\d:\d\d\./);
  assert.match(refusedRunNl(givenUp), /de site antwoordde met 429 \(te veel verzoeken\), ook nog na pauzes van samen een uur, voor het laatst op /);
});

test("short pauses the site asked for do not count toward the doubling, and Retry-After: 0 gets a second, not five minutes (#749 review)", () => {
  const run = newRun();
  let clock = Date.parse("2026-11-30T10:00:00Z");
  const blockade = new Blockade(run, () => clock);
  const pauseOf = (entry: BlockadeEntry): number | null => (entry.until === null ? null : (Date.parse(entry.until) - Date.parse(entry.at)) / 1000);
  const answer = (retryAfter: string | undefined): number | null => {
    blockade.tooMany("https://www.example.nl/x", retryAfter);
    const entry = blockade.refuses("https://www.example.nl/")!;
    if (entry.until !== null) clock = Date.parse(entry.until) + 1;
    return pauseOf(entry);
  };
  // Three one-second pauses of the site itself: the fourth, without a header, starts the doubling at five minutes.
  assert.deepEqual([answer("1"), answer("1"), answer("1")], [1, 1, 1]);
  assert.equal(answer(undefined), TOO_MANY_PAUSE_SECONDS);
  assert.equal(answer(undefined), 2 * TOO_MANY_PAUSE_SECONDS);
  // Asking to come back at once is a second, not five minutes; a date that has passed is the same.
  assert.equal(answer("0"), 1);
  assert.equal(answer(new Date(clock - 5_000).toUTCString()), 1);
});

test("an outage pauses longer each time the one request after a pause gets no answer, ends with an answer or a page that loads, and keeps growing when the site falls over again at once", async () => {
  const run = newRun();
  let clock = Date.parse("2026-10-23T07:41:00Z");
  let answers = false;
  const probes: string[] = [];
  const blockade = new Blockade(run, () => clock, async (url) => {
    probes.push(url);
    return answers;
  });
  const failThrice = (): void => {
    for (let attempt = 0; attempt < MAX_FAILED_NAVIGATIONS; attempt++) blockade.failed(`https://www.example.nl/${attempt}`);
  };
  // A page of another origin loaded before the site went down: that says nothing about now.
  blockade.loaded("https://other.example.nl/");
  clock += 1000;
  failThrice();
  assert.equal(blockade.refuses("https://www.example.nl/")?.reason, "outage");
  assert.equal(blockade.refuses("https://other.example.nl/"), null, "an outage holds for its own origin");
  assert.deepEqual(probes, [], "no request during the pause");
  const pauses: number[] = [];
  for (let round = 0; round < 5; round++) {
    const outage = blockade.refuses("https://www.example.nl/")!;
    pauses.push((endOf(outage)! - Date.parse(outage.at)) / 1000);
    clock = endOf(outage)! + 1;
    // After the pause everything stays refused until the one request is answered, and asking again starts no second one.
    assert.equal(blockade.refuses("https://www.example.nl/a"), outage);
    assert.equal(blockade.refuses("https://www.example.nl/b"), outage);
    await blockade.pause("https://www.example.nl/c", 0);
  }
  assert.deepEqual(pauses, [FAILURE_PAUSE_SECONDS, 2 * FAILURE_PAUSE_SECONDS, 4 * FAILURE_PAUSE_SECONDS, LONGEST_FAILURE_PAUSE_SECONDS, LONGEST_FAILURE_PAUSE_SECONDS]);
  assert.equal(probes.length, 5, "one request per pause");
  assert.deepEqual(new Set(probes), new Set(["https://www.example.nl/2"]), "it asks the address that failed last");
  // What pending sees: the outage, and since when.
  const pending = new Blockade(run, () => clock, async () => false);
  assert.deepEqual((await pending.outages()).map((entry) => entry.origin), ["https://www.example.nl"]);
  assert.equal(pending.outageSince("https://www.example.nl"), "2026-10-23T07:41:01.000Z");
  // The site answers: the sweep that waits gets in, and so does pending in another process.
  answers = true;
  clock = endOf(blockade.refuses("https://www.example.nl/")!)! + 1;
  assert.equal(await blockade.pause("https://www.example.nl/", LONGEST_FAILURE_PAUSE_SECONDS), null);
  assert.equal(blockade.refuses("https://www.example.nl/"), null);
  assert.ok(readBlockades(run).at(-1)!.back);
  assert.deepEqual(await new Blockade(run, () => clock, async () => false).outages(), []);
  // The site answers and falls over again at once: that is the same outage, so the pause keeps the length the chain
  // had reached instead of starting short again. A page of the origin that loads ends it too.
  failThrice();
  assert.equal(endOf(blockade.refuses("https://www.example.nl/")!)! - clock, LONGEST_FAILURE_PAUSE_SECONDS * 1000);
  blockade.loaded("https://www.example.nl/");
  assert.equal(blockade.refuses("https://www.example.nl/"), null);
  assert.match(blockadesNl(run)[0]!, /^https:\/\/www\.example\.nl had een storing: de site antwoordde niet vanaf 2026-10-23 om \d\d:\d\d, en het onderzoek wachtte 7 keer een pauze af; de site antwoordde weer om \d\d:\d\d, bij een bezoek in de browser\./, "a page that loads is a visit in the browser");
  // A sweep that may wait no longer than the pause hears why, as an agent does.
  failThrice();
  assert.match(new OriginBlocked("https://www.example.nl/", blockade.refuses("https://www.example.nl/")!).message, /^https:\/\/www\.example\.nl\/ is niet opgevraagd: storing van de site: /);
  assert.equal(isLasting(blockade.refuses("https://www.example.nl/")!), false);
});

test("a chain of outages that finally stays down keeps the longest pause instead of falling back to a shorter one", async () => {
  const run = newRun();
  let clock = Date.parse("2026-10-23T07:41:00Z");
  let answers = true;
  const blockade = new Blockade(run, () => clock, async () => answers);
  const settled = async (done: (entries: BlockadeEntry[]) => boolean): Promise<BlockadeEntry[]> => {
    for (let tries = 0; tries < 100 && !done(readBlockades(run)); tries++) await new Promise((resolve) => setTimeout(resolve, 20));
    return readBlockades(run);
  };
  const failThrice = (): void => {
    for (let attempt = 0; attempt < MAX_FAILED_NAVIGATIONS; attempt++) blockade.failed(`https://www.example.nl/${attempt}`);
  };
  blockade.loaded("https://other.example.nl/");
  // Four rounds in which the site answers after the pause and falls over again at once: the pause reaches its maximum.
  for (let round = 0; round < 4; round++) {
    clock += 1000;
    failThrice();
    const outage = blockade.refuses("https://www.example.nl/")!;
    clock = endOf(outage)! + 1;
    assert.equal(await blockade.pause("https://www.example.nl/", LONGEST_FAILURE_PAUSE_SECONDS), null);
  }
  clock += 1000;
  failThrice();
  const before = blockade.refuses("https://www.example.nl/")!;
  assert.equal(endOf(before)! - clock, LONGEST_FAILURE_PAUSE_SECONDS * 1000);
  // The site stops answering at all: the pause after that failed probe is not shorter than the one it had.
  answers = false;
  clock = endOf(before)! + 1;
  const noted = readBlockades(run).length;
  blockade.refuses("https://www.example.nl/");
  const entries = await settled((now) => now.length > noted);
  assert.ok(entries.length > noted, "the failed probe noted the outage");
  const last = entries.at(-1)!;
  assert.ok(Date.parse(last.at) > Date.parse(before.at), "the new entry is a new one");
  assert.equal(Date.parse(last.until!) - Date.parse(last.at), LONGEST_FAILURE_PAUSE_SECONDS * 1000);
});

test("a failed request long after the pause still doubles the pause: the site never answered in between", async () => {
  const run = newRun();
  let clock = Date.parse("2026-10-23T07:41:00Z");
  const blockade = new Blockade(run, () => clock, async () => false);
  blockade.loaded("https://other.example.nl/");
  clock += 1000;
  for (let attempt = 0; attempt < MAX_FAILED_NAVIGATIONS; attempt++) blockade.failed(`https://www.example.nl/${attempt}`);
  const first = blockade.refuses("https://www.example.nl/")!;
  assert.equal(endOf(first)! - clock, FAILURE_PAUSE_SECONDS * 1000);
  // Nothing asks the site until `pending` runs, well past a relapse after the end of the pause.
  clock = endOf(first)! + (RELAPSE_SECONDS + 600) * 1000;
  const [second] = await blockade.outages();
  assert.notEqual(second, first, "the failed request noted a new pause");
  assert.equal(endOf(second!)! - clock, 2 * FAILURE_PAUSE_SECONDS * 1000);
});

test("a note that comes after the navigations timed out still counts from when the site began to fail", async () => {
  const run = newRun();
  let clock = Date.parse("2026-10-23T07:41:00Z");
  const blockade = new Blockade(run, () => clock, async () => true);
  const url = "https://www.example.nl/";
  const fail = (): void => {
    for (let attempt = 0; attempt < MAX_FAILED_NAVIGATIONS; attempt++) {
      clock += 40_000;
      blockade.failed(`${url}${attempt}`);
    }
  };
  blockade.loaded("https://other.example.nl/");
  // A first outage, answered at once.
  clock += 1000;
  fail();
  clock = endOf(blockade.refuses(url)!)! + 1;
  assert.equal(await blockade.pause(url, LONGEST_FAILURE_PAUSE_SECONDS), null);
  // The site begins to refuse 500 s later. Three navigations of 40 s each mean the note only comes at 620 s, which
  // is outside the relapse window if it is measured from the note.
  clock += 500_000;
  const began = clock;
  fail();
  const second = blockade.refuses(url)!;
  assert.equal(Date.parse(second.at) - began, 3 * 40_000, "the note comes after the three navigations timed out");
  assert.equal(endOf(second)! - Date.parse(second.at), 2 * FAILURE_PAUSE_SECONDS * 1000, "500 s after the answer is a relapse");
  clock = endOf(second)! + 1;
  assert.equal(await blockade.pause(url, LONGEST_FAILURE_PAUSE_SECONDS), null);
  // A third outage 100 s after the answer: the chain has two links, and the late note of the second does not break it.
  clock += 100_000;
  fail();
  const third = blockade.refuses(url)!;
  assert.equal(endOf(third)! - Date.parse(third.at), 4 * FAILURE_PAUSE_SECONDS * 1000);
});

test("a site that was back for longer than a relapse stays a new outage, with the short pause", async () => {
  const run = newRun();
  let clock = Date.parse("2026-10-23T07:41:00Z");
  const blockade = new Blockade(run, () => clock, async () => true);
  const failThrice = (): void => {
    for (let attempt = 0; attempt < MAX_FAILED_NAVIGATIONS; attempt++) blockade.failed(`https://www.example.nl/${attempt}`);
  };
  blockade.loaded("https://other.example.nl/");
  clock += 1000;
  failThrice();
  const first = blockade.refuses("https://www.example.nl/")!;
  clock = endOf(first)! + 1;
  // The one request answers, so the site is back.
  assert.equal(blockade.refuses("https://www.example.nl/"), first);
  assert.equal(await blockade.pause("https://www.example.nl/", LONGEST_FAILURE_PAUSE_SECONDS), null);
  // It stays up longer than a relapse counts for, and falls over again.
  clock += (RELAPSE_SECONDS + 60) * 1000;
  failThrice();
  assert.equal(endOf(blockade.refuses("https://www.example.nl/")!)! - clock, FAILURE_PAUSE_SECONDS * 1000);
});

test("the sweep asks a blocked origin nothing, notes a 429 it gets itself, and sees what another process noted", async () => {
  const run = newRun();
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: `${site.origin}/`, origin: site.origin, pages: [] }));
  // Both origins already waited out the pauses of an hour after 429s: the next 429 on a page gives the origin up.
  const start = Date.now() - 7_200_000;
  const spent = (origin: string): BlockadeEntry[] => [300, 600, 1200, 1500].map((seconds, index) => ({ origin, reason: "429", at: new Date(start + index * 1000).toISOString(), until: new Date(start + index * 1000 + seconds * 1000).toISOString(), url: `${origin}/x` }));
  writeFileSync(join(run, BLOCKADES_FILE), JSON.stringify({ origins: [...spent(site.otherOrigin), ...spent(site.origin)] }));
  setRunBlockade(run);
  const browser = await launchBrowser();
  try {
    const page = await (await newContext(browser, { writes: null })).newPage();
    // The session process, another process, notes a 429 for an origin of its own that is spent: that holds for the sweep at once.
    new Blockade(run).tooMany(`${site.otherOrigin}/x`, undefined);
    await assert.rejects(loadPage(page, `${site.otherOrigin}/`), OriginBlocked);
    // A 429 for a page of the site: noted for the rest of the run next to what the other process noted, and the page is not measured.
    await assert.rejects(loadPage(page, `${site.origin}/too-many`), (error: Error) => error instanceof OriginBlocked && /\/too-many is niet opgevraagd: .*met 429 \(te veel verzoeken\), ook nog na pauzes van samen een uur; loep vraagt daar de rest van de run niets meer/.test(error.message));
    const lasting = readBlockades(run).filter((entry) => entry.until === null);
    assert.deepEqual(lasting.map((entry) => [entry.origin, entry.reason]), [[site.otherOrigin, "429"], [site.origin, "429"]]);
    // The next page of that origin is not asked for, nor what a page asks of it.
    const count = site.requests.length;
    await assert.rejects(loadPage(page, `${site.origin}/`), OriginBlocked);
    await page.evaluate((url) => fetch(url).catch(() => null), `${site.origin}/form.html`);
    assert.equal(site.requests.length, count, "nothing more reached the site");
  } finally {
    setRunBlockade(null);
    await browser.close();
  }
});

test("a page that still answers 429 after the pause is not measured as the error page (#749 review)", async () => {
  const run = newRun();
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: `${site.origin}/`, origin: site.origin, pages: [] }));
  setRunBlockade(run);
  const browser = await launchBrowser();
  try {
    const page = await (await newContext(browser, { writes: null })).newPage();
    const before = reached("/too-many");
    // The site keeps saying "too many": the page comes back once with a second pause, and is no measurement.
    await assert.rejects(loadPage(page, `${site.origin}/too-many?retry=1`), (error: Error) => error instanceof OriginBlocked && /is niet opgevraagd: .*met 429 \(te veel verzoeken\)/.test(error.message));
    assert.equal(reached("/too-many") - before, 2, "asked twice, and then left alone");
  } finally {
    setRunBlockade(null);
    await browser.close();
  }
});

test("the sweep waits out a short pause for what a page that is already open asks: a 429 of another page does not take its stylesheet or script away", async () => {
  const run = newRun();
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: `${site.origin}/`, origin: site.origin, pages: [] }));
  setRunBlockade(run);
  const browser = await launchBrowser();
  try {
    const page = await (await newContext(browser, { writes: null })).newPage();
    await loadPage(page, `${site.origin}/`);
    // Another page of the sweep gets a 429 with Retry-After: 1 while this one is open.
    new Blockade(run).tooMany(`${site.origin}/too-many`, "1");
    const until = endOf(readBlockades(run)[0]!)!;
    const count = reached("/form.html");
    const status = await page.evaluate((url) => fetch(url).then((response) => response.status, () => null), `${site.origin}/form.html`);
    assert.equal(status, 200, "the request arrived after the pause, not refused");
    assert.equal(reached("/form.html"), count + 1);
    assert.ok(Date.now() >= until, "it did not go before the pause was over");
  } finally {
    setRunBlockade(null);
    await browser.close();
  }
});

test("a script that a longer pause still refuses is noted as not arrived, not dropped without a word", async () => {
  const run = newRun();
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: `${site.origin}/`, origin: site.origin, pages: [] }));
  setRunBlockade(run);
  const browser = await launchBrowser();
  try {
    const context = await newContext(browser, { writes: null });
    const missed: NotLoaded[] = [];
    watchNotLoaded(context, { hosts: [new URL(site.origin).host] }, (entry) => missed.push(entry));
    const page = await context.newPage();
    await loadPage(page, `${site.origin}/`);
    // Short enough to wait out before a navigation, too long for a page that is loading.
    new Blockade(run).tooMany(`${site.origin}/too-many`, "50");
    const started = Date.now();
    const loaded = await page.evaluate((src) => new Promise<boolean>((resolve) => document.head.append(Object.assign(document.createElement("script"), { src, onload: () => resolve(true), onerror: () => resolve(false) }))), `${site.origin}/voiceover.js`);
    assert.equal(loaded, false);
    assert.ok(Date.now() - started < 30_000, "it did not wait the long pause out");
    assert.equal(missed.length, 1);
    assert.equal(missed[0]!.resourceType, "script");
    assert.match(missed[0]!.error, /pauze na een 429/);
  } finally {
    setRunBlockade(null);
    await browser.close();
  }
});

test("an embedded frame of another party that keeps failing is paused, never an outage of the site, and pending does not stop the run for it", async () => {
  const run = newRun();
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: "https://www.example.nl/", origins: ["https://www.example.nl"], pages: [{ url: "https://www.example.nl/" }, { url: "https://video.example.com/embed/1" }] }));
  const clock = Date.parse("2026-11-16T09:41:00Z");
  const blockade = new Blockade(run, () => clock, async () => false);
  for (let attempt = 0; attempt < MAX_FAILED_NAVIGATIONS; attempt++) blockade.failed(`https://video.example.com/embed/${attempt}`);
  assert.equal(blockade.refuses("https://video.example.com/embed/9")?.reason, "failures");
  assert.equal(blockade.refuses("https://www.example.nl/"), null, "the site itself is asked as before");
  assert.deepEqual(await new Blockade(run, () => clock, async () => false).outages(), []);
  // An outage of the frame that an older version noted does not stop the run either.
  writeFileSync(join(run, BLOCKADES_FILE), JSON.stringify({ origins: [{ origin: "https://video.example.com", reason: "outage", at: new Date(clock - 60_000).toISOString(), until: new Date(clock + 240_000).toISOString(), url: "https://video.example.com/embed/2" }] }));
  assert.deepEqual(await new Blockade(run, () => clock, async () => false).outages(), []);
  // The site itself still has an outage when nothing of it loads.
  for (let attempt = 0; attempt < MAX_FAILED_NAVIGATIONS; attempt++) blockade.failed(`https://www.example.nl/${attempt}`);
  assert.deepEqual((await new Blockade(run, () => clock, async () => false).outages()).map((entry) => entry.origin), ["https://www.example.nl"]);
});

test("a 429 of the site makes the run go slower, and a 429 of a window of another party does not (#749)", async () => {
  const run = newRun();
  await writeManifest(run, { command: "inventory" });
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: "https://www.example.nl/", origin: "https://www.example.nl", pages: [{ url: "https://www.example.nl/" }, { url: "https://video.example.com/embed/1" }] }));
  const blockade = new Blockade(run);
  const politeness = new Politeness(0);
  blockade.watchPace(politeness);
  // A window of another party asks nothing of the site: the pace stays as it was.
  blockade.tooMany("https://video.example.com/embed/1", "1", false);
  assert.equal(runSlowedBy429(run), null);
  // A file of the site that gets 429, as the letter type of 28 November: the run goes slower, also because of a subresource.
  blockade.tooMany("https://www.example.nl/font.woff", "1", false);
  assert.equal(runSlowedBy429(run)?.delayMs, SLOW_AFTER_429_MS);
  // The spacing this process already used goes slower too, without a new process.
  await politeness.before("https://www.example.nl/");
  assert.ok(politeness.remaining("https://www.example.nl/") >= SLOW_AFTER_429_MS - 500, "the navigation waits at least five seconds");
  assert.match(slowedAfter429Nl(run)!, /^De site vroeg om minder verkeer: na een 429 op \d{4}-\d\d-\d\d om \d\d:\d\d ging het onderzoek met 5 seconden tussen twee navigaties verder\.$/);
});

test("a run that cannot note the 429 goes slower in this process all the same (#749)", async () => {
  const run = newRun();
  await writeManifest(run, { command: "inventory" });
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: "https://www.example.nl/", origin: "https://www.example.nl", pages: [{ url: "https://www.example.nl/" }] }));
  // A directory where the mark belongs: the run stays writable, so the blockade is noted, but the mark is not.
  mkdirSync(join(run, SLOWED_FILE));
  const blockade = new Blockade(run);
  const politeness = new Politeness(0);
  blockade.watchPace(politeness);
  blockade.tooMany("https://www.example.nl/", "1", false);
  assert.equal(runSlowedBy429(run), null, "nothing was written");
  await politeness.before("https://www.example.nl/");
  assert.ok(politeness.remaining("https://www.example.nl/") >= SLOW_AFTER_429_MS - 500, "the navigation after the 429 waits the slower pace regardless");
});

test("a 429 during the sweep makes its spacing go slower for the rest of the run (#749)", async () => {
  const run = newRun();
  await writeManifest(run, { command: "inventory" });
  writeFileSync(join(run, "inventory.json"), JSON.stringify({ baseUrl: `${site.origin}/`, origin: site.origin, pages: [] }));
  setRunBlockade(run);
  const politeness = new Politeness(0);
  try {
    spaceNavigations(politeness);
    runBlockade()!.blockade.tooMany(`${site.origin}/too-many`, "1");
    await politeness.before(`${site.origin}/`);
    assert.ok(politeness.remaining(`${site.origin}/`) >= SLOW_AFTER_429_MS - 500, "the next page of the sweep waits at least five seconds");
    assert.equal(runSlowedBy429(run)?.delayMs, SLOW_AFTER_429_MS);
  } finally {
    spaceNavigations(null);
    setRunBlockade(null);
  }
});

test("a 429 makes the sessions go slower: the next navigation waits five seconds, and a session started later hears the slower pace (#749)", async () => {
  const run = newRun();
  await writeManifest(run, { command: "inventory" });
  const { daemon, loep } = await daemonFor(run);
  try {
    const start = site.requests.length;
    const answered = await loep("open", "/too-many?retry=1");
    assert.equal(answered.print.status, 429);
    assert.equal(runSlowedBy429(run)?.delayMs, SLOW_AFTER_429_MS);
    // The short pause the site named is over; the page after it still waits the pace the site asked for.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal((await loep("open", "/")).ok, true);
    const asked = site.requests.slice(start);
    const first = asked.find((request) => request.path === "/too-many")!;
    const next = asked.slice(asked.indexOf(first)).find((request) => request.path === "/")!;
    // The moment the run noted the 429 is the moment the slower pace began; the page after it waits that pace.
    const marked = Date.parse(runSlowedBy429(run)!.at);
    assert.ok(marked >= first.at, "the mark is written after the request that got the 429 arrived");
    assert.ok(next.at - marked >= 4000, `the page waited ${next.at - marked} ms after the 429 was noted`);
    const started = await daemon.handle({ op: "start", session: "later" });
    assert.equal((started.print.limits as { navigationDelayMs: number }).navigationDelayMs, SLOW_AFTER_429_MS);
  } finally {
    await daemon.close();
  }
  assert.match(slowedAfter429Nl(run)!, /^De site vroeg om minder verkeer: na een 429 op \d{4}-\d\d-\d\d om \d\d:\d\d ging het onderzoek met 5 seconden tussen twee navigaties verder\.$/);
});
