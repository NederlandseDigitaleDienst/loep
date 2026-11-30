import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright";
import { launchBrowser } from "../src/browser/session.ts";
import { checkSite } from "../src/commands/explore.ts";
import { ModelSweep } from "../src/commands/modelsweep.ts";
import { Blockade, BLOCKADES_FILE, endOf, readBlockades, type BlockadeEntry } from "../src/session/blockade.ts";
import { replayEnv } from "../src/session/recipe.ts";
import { SITE_CHECK_FILE, SITE_MODEL_FILE } from "../src/lib/sitemodel.ts";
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

/** A run whose inventory holds the one page a site model needs, for check-site. */
function pageRun(): string {
  const dir = mkdtempSync(join(tmpdir(), "loep-replay-blockade-"));
  runs.push(dir);
  writeFileSync(join(dir, "inventory.json"), JSON.stringify({
    baseUrl: `${site.origin}/`,
    origin: site.origin,
    sitemapUrls: 0,
    notFoundProbe: `${site.origin}/niet-gevonden`,
    pages: [{ url: `${site.origin}/`, slug: "start", status: 200, title: "Testsite sessie", lang: "nl", templateHash: "t", contentHash: "c", foundVia: [], counts: {} }],
    skipped: [],
    totals: {},
  }));
  return dir;
}

async function launch(): Promise<Browser> {
  const browser = await launchBrowser();
  browsers.push(browser);
  return browser;
}

/** Note a pause of `seconds` on the site, as another page of the sweep that got a 429 would, and return when it ends. */
function pause(seconds: string): number {
  new Blockade(runs.at(-1)!).tooMany(`${site.origin}/too-many`, seconds);
  return endOf(readBlockades(runs.at(-1)!).at(-1)!)!;
}

const lasting = (): BlockadeEntry => ({ origin: site.origin, reason: "429", at: new Date().toISOString(), until: null, url: `${site.origin}/x`, waited: 3600 });

/** A run whose site model passed check-site, with one blocker and the recipe that closes it. */
function checkedRun(): string {
  const dir = newRun();
  const model = {
    version: 1,
    baseUrl: `${site.origin}/`,
    descriptionNl: "Een kleine testsite om de veegronde op te proberen, met één melding die bij het eerste bezoek over de pagina ligt.",
    pageTypes: [{ id: "start", descriptionNl: "Startpagina", representative: `${site.origin}/`, pages: [`${site.origin}/`] }],
    blockers: [{ id: "cookies", kind: "cookie-banner", descriptionNl: "Cookiemelding", recipe: "blocker-cookies", postcondition: { kind: "gone", selector: "#banner" } }],
    components: [],
    processes: [],
    frames: [],
    notesNl: [],
  };
  const text = JSON.stringify(model, null, 2);
  writeFileSync(join(dir, SITE_MODEL_FILE), text);
  writeFileSync(join(dir, SITE_CHECK_FILE), JSON.stringify({ ok: true, siteSha256: createHash("sha256").update(text).digest("hex"), checkedAt: "", problems: [], replays: [] }));
  mkdirSync(join(dir, "recipes"), { recursive: true });
  writeFileSync(join(dir, "recipes", "blocker-cookies.json"), JSON.stringify({ id: "abc", start: { url: `${site.origin}/`, width: 1280, height: 800, scheme: "light" }, steps: [], name: "blocker-cookies", savedBy: "explore", savedAt: "2026-01-01T00:00:00Z", url: `${site.origin}/`, domSha256: null }));
  return dir;
}

test("the site model's replay environment waits out a short pause after a 429 for a page that is already open", async () => {
  const run = newRun();
  const env = await replayEnv(await launch(), run);
  const { surface } = await openSurface(env, { url: `${site.origin}/`, width: 1280, height: 800, scheme: "light" });
  try {
    // Another page of the sweep gets a 429 with Retry-After: 1 while this one is open.
    const until = pause("1");
    const before = site.requests.length;
    const status = await surface.page.evaluate((url) => fetch(url).then((response) => response.status, () => null), `${site.origin}/form.html`);
    const arrived = site.requests.slice(before).find((request) => request.path === "/form.html");
    assert.equal(status, 200, "the request arrived after the pause, not refused");
    assert.ok(arrived, "the request reached the site");
    assert.ok(arrived.at >= until, `it arrived at ${arrived.at}, before the pause ended at ${until}`);
  } finally {
    await surface.context.close();
  }
});

test("the site model's replay environment opens a page after a short pause, as the rest of the sweep does", async () => {
  const run = newRun();
  const until = pause("1");
  const env = await replayEnv(await launch(), run);
  const before = site.requests.length;
  const { surface } = await openSurface(env, { url: `${site.origin}/`, width: 1280, height: 800, scheme: "light" });
  try {
    const arrived = site.requests.slice(before).find((request) => request.path === "/");
    assert.ok(arrived, "the page opened");
    assert.ok(arrived.at >= until, `the page opened at ${arrived.at}, before the pause ended at ${until}`);
    assert.match(surface.page.url(), new RegExp(`^${site.origin.replace(/[.]/g, "\\.")}/`));
  } finally {
    await surface.context.close();
  }
});

test("a session's replay refuses a request during a pause at once, without waiting it out", async () => {
  const run = newRun();
  const base = await replayEnv(await launch(), run);
  const env = { ...base, waitOutPause: false };
  const { surface } = await openSurface(env, { url: `${site.origin}/`, width: 1280, height: 800, scheme: "light" });
  try {
    const until = pause("5");
    const before = site.requests.length;
    const failed = await surface.page.evaluate((url) => fetch(url).then(() => false, () => true), `${site.origin}/form.html`);
    assert.equal(failed, true, "the request was refused, not asked");
    assert.equal(site.requests.length, before, "nothing reached the site");
    assert.ok(Date.now() < until, "it was refused at once, not after the pause");
    assert.ok(surface.guard.blocked.some((entry) => entry.kind === "blockade"), "the refusal was noted");
  } finally {
    await surface.context.close();
  }
});

test("the site model's replay environment asks an origin blocked in the run nothing, and says why", async () => {
  const run = newRun();
  writeFileSync(join(run, BLOCKADES_FILE), JSON.stringify({ origins: [lasting()] }));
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

test("the site model sweep records a blocker a lasting blockade keeps it from opening instead of stopping", async () => {
  const run = checkedRun();
  writeFileSync(join(run, BLOCKADES_FILE), JSON.stringify({ origins: [lasting()] }));
  const sweep = await ModelSweep.load(run, await launch());
  const blocker = sweep.openers().find((opener) => opener.base.kind === "blocker");
  assert.ok(blocker, "the model has a blocker to open");
  const opened = await blocker.open!();
  assert.equal(opened.reached, false);
  assert.match(opened.reasonNl!, /is niet opgevraagd: .*met 429/);
});

test("check-site stops on a pause in the run instead of rejecting the model", async () => {
  const run = newRun();
  writeFileSync(join(run, SITE_MODEL_FILE), JSON.stringify({ version: 1 }));
  const until = pause("60");
  await assert.rejects(checkSite(run), (error: Error) => /de site vroeg om minder verkeer/.test(error.message) && /het model is niet afgekeurd/.test(error.message));
  assert.equal(existsSync(join(run, SITE_CHECK_FILE)), false, "no rejected check was written");
  assert.ok(Date.now() < until, "the pause was not waited out");
});

test("check-site stops on an origin given up for the run instead of rejecting the model", async () => {
  const run = newRun();
  writeFileSync(join(run, SITE_MODEL_FILE), JSON.stringify({ version: 1 }));
  writeFileSync(join(run, BLOCKADES_FILE), JSON.stringify({ origins: [lasting()] }));
  await assert.rejects(checkSite(run), (error: Error) => /heeft verzoeken van het onderzoek geweigerd/.test(error.message) && /het model is niet afgekeurd/.test(error.message));
  assert.equal(existsSync(join(run, SITE_CHECK_FILE)), false, "no rejected check was written");
});

test("check-site stops on a 429 during a replay instead of calling it a problem of the model", async () => {
  const run = pageRun();
  writeFileSync(join(run, SITE_MODEL_FILE), JSON.stringify({
    version: 1,
    baseUrl: `${site.origin}/`,
    descriptionNl: "Dit is de testsite van de sessie waarin loep een sitemodel controleert. De site heeft een startpagina en een pagina die na te veel verzoeken een 429 antwoordt. Voor deze controle telt alleen dat een recept naar die laatste pagina kan gaan terwijl de site net om rust vroeg.",
    pageTypes: [{ id: "start", descriptionNl: "Startpagina", representative: `${site.origin}/`, pages: [`${site.origin}/`] }],
    blockers: [],
    components: [],
    processes: [{ id: "zoek", descriptionNl: "Een zoekopdracht die de bezoeker naar een andere pagina brengt", recipe: "proces-te-veel", postcondition: { kind: "text-visible", text: "Te veel verzoeken" } }],
    frames: [],
    notesNl: [],
  }));
  mkdirSync(join(run, "recipes"), { recursive: true });
  writeFileSync(join(run, "recipes", "proces-te-veel.json"), JSON.stringify({ name: "proces-te-veel", savedBy: "explore", savedAt: "2026-01-01T00:00:00Z", url: null, domSha256: null, start: { url: `${site.origin}/`, width: 1280, height: 800, scheme: "light" }, steps: [{ command: "goto", args: [`${site.origin}/too-many?retry=1`], options: {}, target: null }] }));
  await assert.rejects(checkSite(run), (error: Error) => /\. De controle van het sitemodel is hier gestopt/.test(error.message) && /het model is niet afgekeurd/.test(error.message));
  assert.equal(existsSync(join(run, SITE_CHECK_FILE)), false, "no rejected check was written");
});
