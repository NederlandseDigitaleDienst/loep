import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { PNG } from "pngjs";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { focusIndicatorOf, type FocusMeasurement } from "../src/instruments/focus.ts";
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

test("a checkbox that CSS draws left of its label shows its focus there, and one without a mark shows none", async () => {
  const page = await open("/focus-generated.html");
  const dir = tempDir("loep-focus-generated-");
  const walk = (await tabWalk(page, { fromTop: true, focusDir: join(dir, "focus"), focusPath: "focus" })) as unknown as { stops: Stop[] };
  const images = { focused: join(dir, "met.png"), unfocused: join(dir, "zonder.png") };
  const both = async (id: string): Promise<[Stop, FocusMeasurement]> => [walk.stops.find((entry) => entry.path.at(-1) === `#${id}`)!, (await focusIndicatorOf(page, [`#${id}`], images))!];
  for (const id of ["dik", "inline", "midden", "omvat", "stroom", "spanvak", "plat-een", "gerekt"]) {
    for (const found of await both(id)) {
      assert.equal(found.clipVerified, true, `${id} is gemeten: ${found.focusNotMeasured}`);
      // A border of one pixel more is a small part of the label, and a clear part of the square itself.
      assert.ok(found.focusPixelShare! > 2 * SEEN, `${id}: ${found.focusPixelShare}`);
      assert.match(found.indicatorOn!, /::(before|after)$/, id);
    }
  }
  // An outline on the input that nobody sees is no mark, and neither is one that is cut off.
  for (const id of ["niets", "afgeknipt", "plat-niets", "gerekt-niets"]) {
    for (const found of await both(id)) {
      assert.equal(found.clipVerified, true, id);
      assert.equal(found.focusPixelShare, 0, id);
      assert.equal(found.indicatorOn, undefined, id);
    }
  }
  // The picture shows the square, also when nothing changes: whoever judges it has to see the control and not only its words.
  await focusIndicatorOf(page, ["#niets"], images);
  const picture = PNG.sync.read(await readFile(images.focused));
  assert.ok(picture.width > 600 + 40, `${picture.width}`);
  await page.context().close();
});

test("the place worked out for what CSS draws is the place the browser gives it", async () => {
  const page = await open("/focus-generated.html");
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
  for (const [selector, id] of [["#dik + label", "dik"], ["#inline + label", "inline"], ["#midden + label", "midden"], ["#omvat + label", "omvat"], ["#stroom + label", "stroom"], ["#spanvak + label span", "spanvak"]]) {
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: selector! });
    const { node } = await cdp.send("DOM.describeNode", { nodeId });
    const drawn = node.pseudoElements!.find((part) => part.pseudoType === "before")!;
    const { model } = await cdp.send("DOM.getBoxModel", { backendNodeId: drawn.backendNodeId });
    const look = await page.evaluate((id) => {
      const library = (window as unknown as { __loep: { registry: Element[]; focusLook: (ref: number) => { shown: { x: number; y: number } } } }).__loep;
      return library.focusLook(library.registry.push(document.getElementById(id)!) - 1).shown;
    }, id!);
    assert.ok(Math.abs(look.x - Math.min(model.border[0]!, model.border[2]!)) <= 1, `${id}: ${look.x} tegenover ${model.border[0]}`);
  }
  await cdp.detach();
  await page.context().close();
});
