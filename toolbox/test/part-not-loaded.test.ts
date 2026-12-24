import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { collect } from "../src/commands/collect.ts";
import { gateChecks } from "../src/commands/gate.ts";
import { partsNotLoaded, watchOutsideMisses, type LoadingPage, type OutsideMiss, type PartsNotLoaded } from "../src/instruments/notloaded.ts";
import { sha256File, writeJson } from "../src/lib/canonical.ts";
import { keyboard, language, legend } from "../src/lib/extractors.ts";
import { loadRun } from "../src/lib/rundata.ts";
import { setRunScope } from "../src/session/safety.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";
import { tempDir } from "./temp-dir.ts";

// A function of another party that reads the page aloud shows an error in English when its own request fails. That is no
// text of the site when the request failed only here, and it is when it fails for every visitor (#973).
let site: FixtureServer;
let browser: Browser;

before(async () => {
  site = await startServer();
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await site.close();
});

const ERROR = "An error has occurred, please try again";

/** Load the page once to see what fails, as the sweep does, and then find out what depends on it. */
async function examine(path: string): Promise<{ missed: OutsideMiss[]; found: PartsNotLoaded }> {
  const missed: OutsideMiss[] = [];
  const open = async (): Promise<LoadingPage> => {
    const context = await newContext(browser);
    watchOutsideMisses(context, [new URL(site.origin).host], (miss) => missed.push(miss));
    await context.addInitScript({ path: INPAGE_PATH });
    const tab = await context.newPage();
    return { context, tab, load: async (mayDismiss) => (await loadPage(tab, `${site.origin}${path}`), await mayDismiss, tab) };
  };
  const first = await open();
  await first.load(Promise.resolve());
  await first.context.close();
  const seen = [...missed];
  return { missed: seen, found: await partsNotLoaded(seen, open) };
}

test("an error that is there only because loep held a request back is of a part that did not load, with its link", { timeout: 120_000 }, async () => {
  const { missed, found } = await examine("/voorlezen.html?post");
  assert.deepEqual(missed.map(({ party, method, why }) => [party, method, why]), [["localhost", "POST", "held"]]);
  assert.deepEqual(found.undecided, []);
  assert.deepEqual(found.parts.map((part) => part.texts.map(({ text }) => text).sort()), [[ERROR, "[?]"]], "not the text the site changes by itself");
});

test("an error after a connection that broke off counts too, and what the site shows once the page is loaded does not", { timeout: 120_000 }, async () => {
  const { missed, found } = await examine("/voorlezen.html?weg");
  assert.equal(missed[0]?.why, "lost");
  assert.deepEqual(found.parts.map((part) => part.texts.map(({ text }) => text).sort()), [[ERROR, "[?]"]]);
});

test("a part that asks only later, and says meanwhile that it is loading, is found as well", { timeout: 120_000 }, async () => {
  const missed: OutsideMiss[] = [{ party: "localhost", method: "POST", address: `${new URL(site.otherOrigin).host}/submit`, why: "held" }];
  const found = await partsNotLoaded(missed, async () => {
    const context = await newContext(browser);
    await context.addInitScript({ path: INPAGE_PATH });
    const tab = await context.newPage();
    return { context, tab, load: async () => (await tab.goto(`${site.origin}/voorlezen.html?later`), tab) };
  });
  assert.deepEqual(found, { parts: [{ party: "localhost", requests: [{ method: "POST", address: missed[0]!.address, why: "held" }], texts: found.parts[0]?.texts ?? [] }], undecided: [] });
  assert.deepEqual(found.parts[0]!.texts.map(({ text }) => text), ["The reader is not available"]);
});

test("an error every visitor sees stays content, and so does text that has nothing to do with the request that failed", { timeout: 120_000 }, async () => {
  const everybody = await examine("/voorlezen.html?404");
  assert.deepEqual(everybody.missed, [], "a file that does not exist is missing for every visitor");
  const always = await examine("/voorlezen.html?altijd&teller");
  assert.equal(always.missed.length, 1, "loep held the count of visits back");
  assert.deepEqual(always.found.parts.map((part) => part.texts), [[]]);
});

test("the requests of a part stand in the same order, whichever failed first", { timeout: 120_000 }, async () => {
  const miss = (path: string): OutsideMiss => ({ party: "localhost", method: "POST", address: `localhost:1/${path}`, why: "held" });
  const orders = [["b", "a"], ["a", "b"]].map((paths) => paths.map(miss));
  const open = async (): Promise<LoadingPage> => {
    const context = await newContext(browser);
    await context.addInitScript({ path: INPAGE_PATH });
    const tab = await context.newPage();
    const ask = async (): Promise<void> => tab.evaluate(() => void ["b", "a"].map((path) => fetch(`http://localhost:1/${path}`, { method: "POST" }).catch(() => undefined)));
    return { context, tab, load: async () => (await tab.goto(`${site.origin}/voorlezen.html`), await ask(), tab) };
  };
  for (const order of orders) assert.deepEqual((await partsNotLoaded(order, open)).parts[0]?.requests.map(({ address }) => address), ["localhost:1/a", "localhost:1/b"]);
});

test("behind a script the page waits for, nothing is put down to the script", { timeout: 120_000 }, async () => {
  const { found } = await examine("/voorlezen-blokkeert.html");
  assert.deepEqual(found.parts, []);
  assert.match(found.undecided[0]!.reasonNl, /bouwt pas verder als het verzoek klaar is/);
});

test("the dossier says of a page which part did not load, marks the rows about it, and the gate names it as a limitation", { timeout: 600_000 }, async () => {
  const run = tempDir("loep-part-not-loaded-");
  const url = `${site.origin}/voorlezen.html?post&altijd`;
  await writeJson(join(run, "inventory.json"), { baseUrl: url, origin: site.origin, sitemapUrls: 0, notFoundProbe: `${site.origin}/404`, pages: [{ url }], skipped: [], totals: {} });
  writeFileSync(join(run, "site.json"), JSON.stringify({ version: 1, baseUrl: url, descriptionNl: "Een proefsite.", pageTypes: [{ id: "start", descriptionNl: "Startpagina", representative: url, pages: [url] }], blockers: [], components: [], processes: [], frames: [], notesNl: [] }, null, 2));
  await writeJson(join(run, "site-check.json"), { ok: true, siteSha256: await sha256File(join(run, "site.json")), checkedAt: new Date().toISOString(), problems: [], replays: [], unusedRecipes: [] });
  await writeJson(join(run, "sample.json"), { method: "fixed-list", seed: "seed", populationSize: 1, note: "", items: [{ id: "P1", url, slug: "start", kind: "page", reason: "test", templateHash: "t", contentHash: "c", title: "Start", status: 200, aliases: [] }] });
  setRunScope(run);
  try {
    await collect({ run });
    const data = await loadRun(run);
    const page = (legend(data, "3.1.2") as Record<string, { partsNotLoaded?: { rows: { party: string; reasonNl: string }[] } }>).P1!;
    assert.deepEqual(page.partsNotLoaded?.rows.map((row) => row.party), ["localhost"]);
    assert.match(page.partsNotLoaded!.rows[0]!.reasonNl, /^POST localhost:\d+\/submit is mislukt \(door loep tegengehouden\)\. Pas daarna verscheen: .*"An error has occurred/);
    // The error is marked in the rows of 3.1.2; the English a visitor always gets is not.
    const blocks = (language(data, "3.1.2") as { textBlocks: { rows: { text: string; notLoaded?: string }[] } }).textBlocks.rows;
    assert.deepEqual(blocks.map((row) => [row.text.slice(0, 9), row.notLoaded !== undefined]).sort(), [["An error ", true], ["Listen to", false]]);
    const focus = JSON.stringify(keyboard(data, "2.4.7"));
    assert.match(focus, /onderdeel van localhost dat in deze run niet laadde/);
    assert.deepEqual(gateChecks(data).limitations.filter((entry) => entry.check === "outside-part-not-loaded").map((entry) => entry.page), ["P1"]);
  } finally {
    setRunScope(null);
    rmSync(run, { recursive: true, force: true });
  }
});
