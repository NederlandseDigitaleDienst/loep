/**
 * A site that stops answering during the sweep (#978): the command stops asking after a few pages, waits with a line
 * that says until when, and goes on where it was. A page that never loads is still a page that failed.
 */
import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { collect } from "../src/commands/collect.ts";
import { launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { readJson, sha256File, writeJson } from "../src/lib/canonical.ts";
import { runSlowedBy429, setSlowAfter429MsForFixture, slowedAfter429Nl } from "../src/lib/pace.ts";
import { sweepIncompleteNl, sweepRunGaps } from "../src/lib/sweep-coverage.ts";
import { loadRun } from "../src/lib/rundata.ts";
import { Blockade, BLOCKADES_FILE, OriginBlocked, readBlockades, setRunBlockade, SiteUnavailable, SITE_WAIT_SECONDS, whenSiteAnswers } from "../src/session/blockade.ts";
import { setRunScope } from "../src/session/safety.ts";
import { tempDir } from "./temp-dir.ts";

let server: Server;
let origin: string;
let down = false;
const dead = new Set<string>();
const asked: string[] = [];
const runs: string[] = [];

before(async () => {
  server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://site").pathname;
    asked.push(path);
    if (down || dead.has(path)) return void request.socket.resetAndDestroy();
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html lang="nl"><head><title>Pagina ${path}</title></head><body><main><h1>${path}</h1></main></body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  setSlowAfter429MsForFixture(10);
});

after(async () => {
  setSlowAfter429MsForFixture(null);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  for (const dir of runs) rmSync(dir, { recursive: true, force: true });
});

const newRun = async (paths: string[], origins: string[] = [origin]): Promise<string> => {
  const run = tempDir("loep-site-down-");
  runs.push(run);
  await writeJson(join(run, "inventory.json"), { baseUrl: `${origin}/`, origin, origins, sitemapUrls: 0, notFoundProbe: `${origin}/404`, pages: paths.map((path) => ({ url: `${origin}${path}`, status: 200 })), skipped: [], totals: {} });
  return run;
};

const START = Date.parse("2026-12-07T22:30:00Z");

test("one or two pages that never load are no outage, three in a row are, and the command that meets the third stops at once", async () => {
  const run = await newRun(["/"]);
  setRunBlockade(run);
  dead.clear();
  for (const path of ["/a", "/b", "/c"]) dead.add(path);
  const browser = await launchBrowser();
  try {
    const page = await (await newContext(browser, { writes: null })).newPage();
    await loadPage(page, `${origin}/`);
    // The sweep tries every page twice: that is still one page that fails.
    for (const path of ["/a", "/a", "/b", "/b"]) await assert.rejects(loadPage(page, `${origin}${path}`), (error: Error) => !(error instanceof OriginBlocked) && /ERR_/.test(error.message));
    assert.deepEqual(readBlockades(run), []);
    await assert.rejects(loadPage(page, `${origin}/c`), SiteUnavailable);
    const [entry] = readBlockades(run);
    assert.equal(entry!.reason, "outage");
    assert.equal(entry!.probeUrl, `${origin}/`, "the question after the pause goes to a page that loaded, not to one that may be dead");
    const count = asked.length;
    await assert.rejects(loadPage(page, `${origin}/`), SiteUnavailable);
    assert.equal(asked.length, count, "nothing is asked during the pause");
    assert.equal(runSlowedBy429(run)?.reason, "connection");
    assert.match(slowedAfter429Nl(run)!, /^De site verbrak of weigerde verbindingen: vanaf \d{4}-\d\d-\d\d om \d\d:\d\d ging het onderzoek met .* tussen twee navigaties verder\.$/);
  } finally {
    setRunBlockade(null);
    dead.clear();
    await browser.close();
  }
});

test("after an outage the site came back from, the pages that made it do not make the next one", async () => {
  const run = await newRun(["/"]);
  let clock = START;
  const blockade = new Blockade(run, () => clock, async () => true);
  const failAll = (paths: string[]): void => paths.forEach((path) => blockade.failed(`${origin}${path}`, { distinct: true }));
  failAll(["/a", "/b", "/c"]);
  assert.equal(readBlockades(run).length, 1);
  clock += 301_000;
  assert.equal(await blockade.sweepWaits(), null);
  failAll(["/a", "/b", "/c", "/a"]);
  assert.equal(readBlockades(run).length, 1, "three dead pages would otherwise stop the sweep every time");
  failAll(["/d", "/e", "/f"]);
  assert.equal(readBlockades(run).length, 2, "other pages that fail are a new outage");
});

test("a part of the site that is gone does not hold up the pages of the rest", async () => {
  const other = "https://oud.example.nl";
  const run = await newRun(["/"], [origin, other]);
  const blockade = new Blockade(run, () => START, async (url) => url.startsWith(origin));
  for (const path of ["/a", "/b", "/c"]) blockade.failed(`${other}${path}`, { distinct: true });
  assert.equal(blockade.heldUp()?.origin, other);
  assert.equal(await blockade.sweepWaits(), null, "one visit to the other origin tells that the site itself answers");
  assert.equal(blockade.heldUp(), null);
});

test("a command waits for the site with a line each time, runs again, and gives up with the reason after an hour and a half", async () => {
  const run = await newRun(["/"]);
  let clock = START;
  let back = false;
  const blockade = new Blockade(run, () => clock, async () => back);
  const lines: string[] = [];
  const waits: number[] = [];
  const options = {
    blockade,
    now: () => clock,
    say: (line: string) => void lines.push(line),
    sleep: async (ms: number) => {
      waits.push(Math.round(ms / 60_000));
      clock += ms;
      if (waits.length === 2) back = true;
    },
  };
  let tries = 0;
  const work = async (): Promise<string> => {
    if (++tries > 1) return "klaar";
    for (const path of ["/a", "/b", "/c"]) blockade.failed(`${origin}${path}`, { distinct: true });
    throw new SiteUnavailable(`${origin}/c`, blockade.heldUp()!);
  };
  assert.equal(await whenSiteAnswers(work, options), "klaar");
  assert.deepEqual(waits, [5, 10]);
  assert.equal(lines.length, 3);
  assert.match(lines[0]!, /^Storing van de site: .*loep vraagt de site niets, wacht tot \d\d:\d\d en kijkt dan of ze weer antwoordt$/);
  assert.equal(lines[2], "De site antwoordt weer: de meting gaat verder");

  back = false;
  waits.push(0);
  tries = 0;
  clock += 3_600_000;
  const before = waits.length;
  await assert.rejects(whenSiteAnswers(async () => {
    for (const path of ["/d", "/e", "/f"]) blockade.failed(`${origin}${path}`, { distinct: true });
    throw new SiteUnavailable(`${origin}/f`, blockade.heldUp()!);
  }, options), /loep wachtte hier al 75 minuten op de site en stopt nu\. Wat gemeten is, blijft staan\. Meet niet meteen opnieuw/);
  assert.deepEqual(waits.slice(before), [5, 10, 20, 40]);
  assert.ok(waits.slice(before).reduce((sum, minutes) => sum + minutes * 60, 0) <= SITE_WAIT_SECONDS);
  // An error of another kind is no reason to wait.
  back = true;
  clock += 7_200_000;
  await assert.rejects(whenSiteAnswers(async () => Promise.reject(new Error("iets anders")), options), /^Error: iets anders$/);
});

test("collect stops at a site that went down, keeps what it measured, and measures the rest when the site is back", { timeout: 600_000 }, async () => {
  const paths = ["/", "/een", "/twee", "/drie", "/vier"];
  const run = await newRun(paths);
  const url = `${origin}/`;
  writeFileSync(join(run, "site.json"), JSON.stringify({ version: 1, baseUrl: url, descriptionNl: "Een proefsite.", pageTypes: [{ id: "start", descriptionNl: "Pagina", representative: url, pages: paths.map((path) => `${origin}${path}`) }], blockers: [], components: [], processes: [], frames: [], notesNl: [] }));
  await writeJson(join(run, "site-check.json"), { ok: true, siteSha256: await sha256File(join(run, "site.json")), checkedAt: new Date().toISOString(), problems: [], replays: [], unusedRecipes: [] });
  await writeJson(join(run, "sample.json"), { method: "fixed-list", seed: "seed", populationSize: paths.length, note: "", items: paths.map((path, index) => ({ id: `P${index + 1}`, url: `${origin}${path}`, slug: `p${index + 1}`, kind: "page", reason: "test", templateHash: "t", contentHash: `c${index}`, title: path, status: 200, aliases: [] })) });
  setRunScope(run);
  setRunBlockade(run);
  try {
    // The sample's last four pages do not answer: the third of them makes it an outage, and the fourth is not asked for.
    for (const path of paths.slice(1)) dead.add(path);
    asked.length = 0;
    await assert.rejects(collect({ run }), SiteUnavailable);
    assert.ok(!asked.includes("/vier"), "the site is left alone");
    const facts = (nr: number): string => join(run, "pages", `p${nr}`, "facts.json");
    assert.ok(existsSync(facts(1)));
    assert.ok(!existsSync(join(run, "manifest.json")), "a collect that stopped is no measuring again for the gate");

    dead.clear();
    const entries = readBlockades(run).map((entry) => ({ ...entry, back: new Date().toISOString(), backBy: "browser" }));
    writeFileSync(join(run, BLOCKADES_FILE), JSON.stringify({ origins: entries }));
    // A process that begins after the outage, as a command that is given again.
    setRunBlockade(run);
    dead.add("/vier");
    asked.length = 0;
    await collect({ run });
    for (const nr of [2, 3, 4]) assert.equal((await readJson<{ collectError?: string }>(facts(nr))).collectError, undefined, `page ${nr} is measured now`);
    // One page that never loads is a gap of that page, and the advice is to wait first.
    const loaded = await loadRun(run);
    assert.match(sweepRunGaps(loaded).pagesLoaded[0]!.missingNl, /de site gaf geen antwoord, dus wacht eerst een kwartier en draai collect dan opnieuw voor deze pagina\.$/);
    assert.match(sweepIncompleteNl(loaded)!, /De site gaf geen antwoord: wacht eerst een kwartier\. Draai sweep opnieuw en daarna tasks$/);
  } finally {
    dead.clear();
    setRunBlockade(null);
    setRunScope(null);
  }
});
