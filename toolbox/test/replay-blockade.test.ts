import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { launchBrowser } from "../src/browser/session.ts";
import { Blockade, BLOCKADES_FILE, endOf, readBlockades, type BlockadeEntry } from "../src/session/blockade.ts";
import { replayEnv } from "../src/session/recipe.ts";
import { openSurface } from "../src/session/surface.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";

// The replay environment of the site model runs a recipe the same way a session does, with the safety
// of a session around the page. A 429 the site answers must slow it down as it slows the rest of the
// sweep down (#715).

let site: FixtureServer;
const runs: string[] = [];
const browsers: Browser[] = [];

before(async () => {
  site = await startServer();
});

after(async () => {
  for (const browser of browsers) await browser.close();
  await site.close();
  for (const dir of runs) rmSync(dir, { recursive: true, force: true });
});

function newRun(): string {
  const dir = mkdtempSync(join(tmpdir(), "loep-replay-blockade-"));
  runs.push(dir);
  writeFileSync(join(dir, "inventory.json"), JSON.stringify({ baseUrl: `${site.origin}/`, origin: site.origin, pages: [] }));
  return dir;
}

async function launch(): Promise<Browser> {
  const browser = await launchBrowser();
  browsers.push(browser);
  return browser;
}

const reached = (path: string): number => site.requests.filter((request) => request.path === path).length;

test("the site model's replay environment waits out a short pause after a 429 for a page that is already open", async () => {
  const run = newRun();
  const env = await replayEnv(await launch(), run);
  const { surface } = await openSurface(env, { url: `${site.origin}/`, width: 1280, height: 800, scheme: "light" });
  try {
    // Another page of the sweep gets a 429 with Retry-After: 1 while this one is open.
    new Blockade(run).tooMany(`${site.origin}/too-many`, "1");
    const until = endOf(readBlockades(run).at(-1)!)!;
    const count = reached("/form.html");
    const status = await surface.page.evaluate((url) => fetch(url).then((response) => response.status, () => null), `${site.origin}/form.html`);
    assert.equal(status, 200, "the request arrived after the pause, not refused");
    assert.equal(reached("/form.html"), count + 1);
    assert.ok(Date.now() >= until, "it did not go before the pause was over");
  } finally {
    await surface.context.close();
  }
});

test("the site model's replay environment asks an origin blocked in the run nothing, and says why", async () => {
  const run = newRun();
  const lasting: BlockadeEntry = { origin: site.origin, reason: "429", at: new Date().toISOString(), until: null, url: `${site.origin}/x`, waited: 3600 };
  writeFileSync(join(run, BLOCKADES_FILE), JSON.stringify({ origins: [lasting] }));
  const env = await replayEnv(await launch(), run);
  await assert.rejects(openSurface(env, { url: `${site.origin}/`, width: 1280, height: 800, scheme: "light" }), (error: Error) => /is niet opgevraagd: .*met 429 \(te veel verzoeken\).*rest van de run niets meer/.test(error.message));
});

test("the site model's replay environment notes a 429 it gets itself in the run", async () => {
  const run = newRun();
  const env = await replayEnv(await launch(), run);
  const { surface } = await openSurface(env, { url: `${site.origin}/`, width: 1280, height: 800, scheme: "light" });
  try {
    const status = await surface.page.evaluate((url) => fetch(url).then((response) => response.status, () => null), `${site.origin}/too-many`);
    assert.equal(status, 429);
    assert.deepEqual(readBlockades(run).map((entry) => [entry.origin, entry.reason]), [[site.origin, "429"]]);
  } finally {
    await surface.context.close();
  }
});
