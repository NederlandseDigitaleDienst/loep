import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { focusIndicatorOf } from "../src/instruments/focus.ts";
import { tabWalk } from "../src/instruments/keyboard.ts";
import { startServer, type FixtureServer } from "./fixtures/session-site/server.ts";
import { tempDir } from "./temp-dir.ts";

let site: FixtureServer;
let browser: Browser;

before(async () => {
  site = await startServer();
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  await site.close();
});

async function open(path: string): Promise<Page> {
  const context = await newContext(browser);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await loadPage(page, `${site.origin}${path}`);
  return page;
}

interface Stop {
  path: string[];
  visible: boolean;
  inViewport: boolean;
  coveredBy: string[] | null;
  clipVerified?: boolean;
  focusNotMeasured?: string;
  focusPixelShare: number | null;
  styleChanges: boolean | null;
  indicatorOn?: string;
  appearsOnFocus?: true;
}

/** The threshold of the dossier under which focus counts as not visible. */
const SEEN = 0.005;

test("the tab walk sees focus where it is drawn: on a child, around an invisible field, on a card, beside a checkbox and after a transition", async () => {
  const page = await open("/focus-elsewhere.html");
  const dir = tempDir("loep-focus-elsewhere-");
  const walk = (await tabWalk(page, { fromTop: true, focusDir: join(dir, "focus"), focusPath: "focus" })) as unknown as { stops: Stop[] };
  const stop = (id: string): Stop => walk.stops.find((entry) => entry.path.at(-1) === `#${id}`)!;
  for (const id of ["skip", "uitleg", "lijst", "kaart", "vink", "traag"]) {
    const found = stop(id);
    assert.ok(found, id);
    assert.equal(found.visible, true, `${id} is te zien`);
    assert.equal(found.inViewport, true, `${id} staat in het venster`);
    assert.equal(found.coveredBy, null, `${id} is niet bedekt`);
    assert.equal(found.clipVerified, true, `${id} is gemeten: ${found.focusNotMeasured}`);
    assert.ok(found.focusPixelShare! > SEEN, `${id}: ${found.focusPixelShare}`);
  }
  assert.equal(stop("skip").appearsOnFocus, true);
  assert.match(stop("lijst").indicatorOn!, /div/);
  assert.match(stop("kaart").indicatorOn!, /div/);
  assert.equal(stop("uitleg").indicatorOn, undefined);
  assert.equal(stop("traag").styleChanges, true);
  // What is wrong stays wrong: a colour behind two buttons does not say which one has focus, and nothing at all is nothing.
  for (const id of ["een", "twee", "niets"]) {
    assert.equal(stop(id).clipVerified, true, id);
    assert.equal(stop(id).indicatorOn, undefined, id);
  }
  assert.equal(stop("niets").focusPixelShare, 0);
  assert.equal(stop("verborgen").visible, false);
  assert.equal(stop("verborgen").clipVerified, false);
  await page.context().close();
});

test("the measurement of one element gives the same answer as the walk, and leaves focus on the element", async () => {
  const page = await open("/focus-elsewhere.html");
  const dir = tempDir("loep-focus-one-");
  const images = { focused: join(dir, "met.png"), unfocused: join(dir, "zonder.png") };
  for (const id of ["skip", "uitleg", "lijst", "kaart", "vink", "traag"]) {
    const found = (await focusIndicatorOf(page, [`#${id}`], images))!;
    assert.equal(found.clipVerified, true, `${id}: ${found.focusNotMeasured}`);
    assert.ok(found.focusPixelShare! > SEEN, `${id}: ${found.focusPixelShare}`);
    assert.equal(await page.evaluate(() => document.activeElement?.id), id);
  }
  assert.equal((await focusIndicatorOf(page, ["#niets"], images))!.focusPixelShare, 0);
  assert.equal((await focusIndicatorOf(page, ["#verborgen"], images))!.clipVerified, false);
  await page.context().close();
});

test("what shows the focus can stick out of the box around the element, or stand outside it", async () => {
  const page = await open("/focus-outside.html");
  const dir = tempDir("loep-focus-outside-");
  const walk = (await tabWalk(page, { fromTop: true, focusDir: join(dir, "focus"), focusPath: "focus" })) as unknown as { stops: Stop[] };
  for (const id of ["net", "zoek", "ver"]) {
    const stop = walk.stops.find((entry) => entry.path.at(-1) === `#${id}`)!;
    assert.equal(stop.clipVerified, true, `${id} is gemeten: ${stop.focusNotMeasured}`);
    assert.match(stop.indicatorOn!, /button/, id);
    // The whole button is in the picture: nearly all of it changes, next to the margin around it.
    assert.ok(stop.focusPixelShare! > 0.5, `${id}: ${stop.focusPixelShare}`);
  }
  await page.context().close();
});
