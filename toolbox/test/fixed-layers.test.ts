import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext, settlePage } from "../src/browser/session.ts";
import { textUnderFixedLayers, underFixedLineNl, type TextUnderFixedLayers } from "../src/instruments/overflow.ts";
import { MINIMUM_TARGET, spacing, tooClose, type Target } from "../src/instruments/target.ts";
import { overlays } from "../src/session/recipe.ts";
import { tempDir } from "./temp-dir.ts";

// WCAG on fixed and sticky content: content is only lost or too close when no scroll position the
// page can reach shows it otherwise, with the fixed element in place. A chat button at the bottom of
// the window lies over a link or a sentence at the top of the page, and a little scrolling clears it.

let fixture: FixtureServer;
let dir: string;
let browser: Browser;

before(async () => {
  dir = tempDir("loep-fixed-layers-");
  // Random ports: a live measurement may hold the default ones.
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(dir, "server.log") });
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await fixture.close();
  rmSync(dir, { recursive: true, force: true });
});

async function open(viewport: { width: number; height: number }): Promise<Page> {
  const context = await newContext(browser, { writes: null, viewport });
  await context.addInitScript({ path: INPAGE_PATH });
  // The cookie notice is chosen already: the chat button is what is measured here.
  await context.addInitScript(() => localStorage.setItem("cookiekeuze", "weigeren"));
  return context.newPage();
}

async function targetsOn(url: string, viewport: { width: number; height: number }): Promise<Target[]> {
  const page = await open(viewport);
  try {
    await loadPage(page, url);
    await settlePage(page);
    // The font of the system differs per machine: in a wide one the link takes two lines and is no small target. Arial, or
    // Liberation Sans that stands in for it on Linux, gives the same widths everywhere.
    await page.addStyleTag({ content: '* { font-family: Arial, "Liberation Sans", sans-serif !important; }' });
    return await call<Target[]>(page, "targetSizes", { followScroll: true });
  } finally {
    await page.context().close();
  }
}

const small = (target: Target): boolean => !target.inlineInText && (target.width < MINIMUM_TARGET || target.height < MINIMUM_TARGET);

test("Berkenveen at 320 by 640: the chat button lies next to a sitemap link only at the top of the page", async () => {
  for (const site of ["clean", "defect"] as const) {
    const targets = await targetsOn(`${fixture.origins[site]}/sitemap.html`, { width: 320, height: 640 });
    const link = targets.find((target) => target.text === "Raadsvergadering terugkijken");
    const chat = targets.find((target) => target.text === "Chat met ons");
    assert.ok(link && chat, `${site}: the link and the chat button are measured`);
    assert.ok(small(link), `${site}: the link is smaller than ${MINIMUM_TARGET} pixels high`);
    assert.equal(chat.pinned?.position, "fixed", `${site}: the chat button is in a fixed box`);
    assert.equal(link.pinned, undefined, `${site}: the link scrolls with the page`);
    const room = spacing(link, targets);
    assert.equal(room.tooCloseTo, null, `${site}: scrolling gives the link room`);
    assert.ok(room.clearsWhenScrolled, `${site}: it says the chat button was too close at the top`);
    assert.equal(room.clearsWhenScrolled.text, "Chat met ons");
    assert.ok(room.clearsWhenScrolled.scrolledBy > 0 && room.clearsWhenScrolled.scrolledBy <= 120, `${site}: a little scrolling down clears it, not ${room.clearsWhenScrolled.scrolledBy}`);
    // Without the scroll positions, the same boxes give the old answer: the chat button is too close.
    const flat = targets.map(({ scroll: _scroll, ...target }) => target);
    assert.equal(tooClose(flat.find((target) => target.text === "Raadsvergadering terugkijken")!, flat)?.text, "Chat met ons", `${site}: at the top of the page the button is within the circle`);
  }
});

const PAGE = (body: string, style = ""): string => `<!doctype html><html lang="nl"><head><style>
body { margin: 0; font: 16px/1.5 sans-serif; }
p { margin: 0 8px 8px; }
.chat { position: fixed; right: 8px; bottom: 8px; width: 140px; height: 44px; }
.balk { position: fixed; left: 0; right: 0; bottom: 0; height: 60px; background: #fff; }
.balk button { width: 100%; height: 60px; }
.kop { position: sticky; top: 0; height: 40px; background: #fff; }
${style}
</style></head><body>${body}</body></html>`;

const filler = (count: number): string => Array.from({ length: count }, (_, index) => `<p>Regel ${index + 1} met wat tekst die de pagina langer maakt.</p>`).join("");

/** Counts the scroll events the page gets from now on. */
const countScrolls = (page: Page): Promise<void> => page.evaluate(() => {
  (window as unknown as { scrolls: number }).scrolls = 0;
  addEventListener("scroll", () => (window as unknown as { scrolls: number }).scrolls++);
});
/** The scroll events counted, after the browser had a frame to send them. */
const scrolls = (page: Page): Promise<number> => page.evaluate(() => new Promise<number>((resolve) => setTimeout(() => resolve((window as unknown as { scrolls: number }).scrolls), 100)));

test("a fixed bar that lies over a small link at every scroll position still makes it too close", async () => {
  const page = await open({ width: 320, height: 400 });
  try {
    // The bar covers the bottom 60 pixels of the window, and the link is the last thing on the page: no scrolling brings it whole above the bar.
    await page.setContent(PAGE(`${filler(30)}<p style="margin-bottom: 48px"><a href="/laatste" id="laatste" style="font-size: 12px">Laatste</a></p><div class="balk"><button>Menu</button></div>`));
    const targets = await call<Target[]>(page, "targetSizes", { followScroll: true });
    const link = targets.find((target) => target.text === "Laatste")!;
    assert.ok(small(link));
    const room = spacing(link, targets);
    assert.equal(room.tooCloseTo?.text, "Menu", "the bar is too close at every scroll position");
    assert.equal(room.clearsWhenScrolled, undefined);
    assert.equal(link.covered, undefined, "its upper half can still be pointed at");
    // The same link wholly under the bar cannot be pointed at: no target, and the dossier names it.
    await page.setContent(PAGE(`${filler(30)}<p><a href="/laatste" id="laatste" style="font-size: 12px">Laatste</a></p><div class="balk"><button>Menu</button></div>`));
    assert.equal((await call<Target[]>(page, "targetSizes", { followScroll: true })).find((target) => target.text === "Laatste")!.covered, true);
    // The same link higher up the page has room once the page is scrolled.
    await page.setContent(PAGE(`${filler(8)}<p><a href="/eerder" id="eerder" style="font-size: 12px">Eerder</a></p>${filler(30)}<div class="balk"><button>Menu</button></div>`));
    const higher = await call<Target[]>(page, "targetSizes", { followScroll: true });
    const earlier = spacing(higher.find((target) => target.text === "Eerder")!, higher);
    assert.equal(earlier.tooCloseTo, null, "a link in the middle of a long page has room once scrolled");
  } finally {
    await page.context().close();
  }
});

test("B1: a position where an opaque fixed header lies over the target is no room", async () => {
  const page = await open({ width: 320, height: 200 });
  try {
    // The header covers the top 150 pixels; below it the chat button stands within 12 pixels to the right of the link.
    await page.setContent(
      PAGE(
        `<div id="kop">Kop</div><div style="height: 160px"></div><a href="/doel" id="doel" style="position: absolute; left: 100px; top: 160px; display: block; width: 18px; height: 12px; font-size: 10px">x</a>${filler(40)}<button class="chat" id="chat">Chat met ons</button>`,
        "#kop { position: fixed; top: 0; left: 0; right: 0; height: 150px; background: #fff; z-index: 2 } .chat { left: 120px; right: auto; bottom: 8px; width: 184px }",
      ),
    );
    const targets = await call<Target[]>(page, "targetSizes", { followScroll: true });
    const link = targets.find((target) => target.path.join(" ") === "#doel")!;
    assert.ok(link.scroll && link.scroll.places.length > 0, "the link is looked at again");
    assert.ok(link.scroll.places.some((place) => !place.onTop), "at some positions the header lies over it");
    assert.ok(link.scroll.places.some((place) => place.onTop), "at others it is in view");
    const room = spacing(link, targets);
    assert.equal(room.tooCloseTo?.text, "Chat met ons", "where nothing lies over the link, the chat button is within its circle");
    assert.equal(room.clearsWhenScrolled, undefined);
  } finally {
    await page.context().close();
  }
});

test("B2: under a scroll lock on html or body there is no other position, and the old answer stands", async () => {
  for (const lock of ["html { overflow: hidden }", "body { overflow-y: clip }"]) {
    const page = await open({ width: 320, height: 640 });
    try {
      await page.setContent(PAGE(`${filler(12)}<p><a href="/doel" style="font-size: 12px; display: inline-block; margin-left: 200px">Doel</a></p>${filler(40)}<button class="chat">Chat met ons</button>`, lock));
      await countScrolls(page);
      const targets = await call<Target[]>(page, "targetSizes", { followScroll: true });
      const link = targets.find((target) => target.text === "Doel")!;
      assert.equal(link.scroll, undefined, `${lock}: no scroll positions are looked at`);
      const close = targets.find((target) => target.text === "Chat met ons")!;
      const near = Math.abs(close.box.y - link.box.y) < 60;
      if (near) assert.equal(tooClose(link, targets)?.text, "Chat met ons", `${lock}: the measurement where the page stands decides`);
      const under = await textUnderFixedLayers(page);
      assert.equal(under.scrollLocked, true, lock);
      assert.ok(under.lines.length > 0 && under.lines.every((line) => line.outcome === "lost" && line.scrollLocked), `${lock}: ${JSON.stringify(under.lines.map((line) => line.outcome))}`);
      assert.match(underFixedLineNl(under.lines[0]!), /De pagina laat zich niet scrollen/);
      const [layer] = await overlays(page);
      assert.equal(layer!.covers!.scrolled, null, `${lock}: overlays does not scroll either`);
      assert.equal(await scrolls(page), 0, `${lock}: the page was not scrolled at all`);
    } finally {
      await page.context().close();
    }
  }
});

test("S1: a small fixed control inside a focusable wrapper around the whole page is not too close to the wrapper", async () => {
  const page = await open({ width: 320, height: 400 });
  try {
    await page.setContent(PAGE(`<div tabindex="-1" id="wrapper">${filler(30)}<button id="hulp" style="position: fixed; right: 8px; bottom: 8px; width: 20px; height: 20px; padding: 0">?</button></div>`));
    const targets = await call<Target[]>(page, "targetSizes", { followScroll: true });
    const button = targets.find((target) => target.path.join(" ") === "#hulp")!;
    const wrapper = targets.findIndex((target) => target.path.join(" ") === "#wrapper");
    assert.ok(wrapper >= 0, "the wrapper is a target");
    assert.deepEqual(button.inside, [wrapper], "the button records the wrapper around it");
    assert.equal(spacing(button, targets).tooCloseTo, null);
  } finally {
    await page.context().close();
  }
});

test("S3: only the measurements whose answer is read scroll the page", async () => {
  const page = await open({ width: 320, height: 400 });
  try {
    await page.setContent(PAGE(`<div class="kop">Kop</div>${filler(40)}<p><a href="/a" style="font-size: 12px">Klein</a></p><button class="chat">Chat met ons</button>`));
    await countScrolls(page);
    await call(page, "overflowReport");
    await call(page, "targetSizes");
    assert.equal(await scrolls(page), 0, "the overflow report and the plain target sizes leave the window alone");
    await textUnderFixedLayers(page);
    assert.ok((await scrolls(page)) > 0, "the text under fixed layers does scroll");
  } finally {
    await page.context().close();
  }
});

test("text under a fixed chat button at the top of the page is readable after scrolling, text under a bar at the end is lost", async () => {
  const page = await open({ width: 640, height: 400 });
  try {
    // At 640 by 400 the button stands over the end of a sentence near the bottom of the window, as on the Mijn pages of Berkenveen at 200%.
    await page.setContent(PAGE(`${filler(11)}<p id="zin" style="margin-right: 0">Een aanvraag blijft een jaar in dit overzicht staan nadat de gemeente heeft beslist over de aanvraag die u deed.</p>${filler(30)}<button class="chat">Chat met ons</button>`));
    const report = await textUnderFixedLayers(page);
    assert.equal(await page.evaluate(() => window.scrollY), 0, "the page stands where it stood");
    const atTop = report.lines.filter((line) => line.coveredAt === 0);
    assert.ok(atTop.length > 0, "the chat button lies over some text at the top of the page");
    for (const line of atTop) {
      assert.equal(line.layer.text, "Chat met ons");
      assert.equal(line.outcome, "readable", `"${line.text}" can be read after scrolling`);
      assert.ok(line.clearsAt! > 0 && line.clearsAt! <= 200, `a little scrolling: ${line.clearsAt}`);
      assert.match(underFixedLineNl(line), /^Het vaste element button "Chat met ons" ligt bovenaan de pagina over een regel van .*\. Na \d+ pixels naar beneden scrollen staat de hele regel in beeld en ligt er niets vasts overheen\.$/);
    }

    // A fixed bar over the last lines of a page: at the top it lies over text that scrolling shows, and the last sentence is under it at every position.
    await page.setContent(PAGE(`${filler(30)}<p id="slot">Dit is de laatste zin van de pagina en die staat altijd onder de balk.</p><div class="balk"><button>Menu</button></div>`));
    const bar = await textUnderFixedLayers(page);
    assert.ok(bar.lines.filter((line) => line.coveredAt === 0).every((line) => line.outcome === "readable"), "what the bar covers at the top is readable further down");
    const last = bar.lines.find((line) => line.text.startsWith("Dit is de laatste zin"));
    assert.ok(last, "the last sentence is found, although the bar does not lie over it at the top of the page");
    assert.equal(last.outcome, "lost", "no scroll position shows the last sentence");
    assert.ok(last.coveredAt > 0);
    assert.match(underFixedLineNl(last), /Op geen van de \d+ scrollposities waarop de hele regel in beeld staat, is de regel vrij\.$/);
  } finally {
    await page.context().close();
  }
});

test("S4: a tall sticky header at 320 by 256 loses the text under it, with the cap reported; a dialog is left out", async () => {
  const page = await open({ width: 320, height: 256 });
  try {
    // 240 of 256 pixels: the classic failure at 400%. Lines of 24 pixels never fit in the 16 pixels that remain.
    await page.setContent(PAGE(`<div class="kop" style="height: 240px">Gemeente met een hoge kop</div>${filler(60)}<div role="dialog" aria-modal="true" style="position: fixed; inset: 0 0 auto auto; width: 10px; height: 10px">x</div>`));
    const under = await textUnderFixedLayers(page);
    assert.ok(under.lines.some((line) => line.outcome === "lost" && line.layer.position === "sticky"), JSON.stringify(under.lines.slice(0, 3)));
    assert.ok(under.linesNotFollowed > 0, "more lines than are followed: the rest is counted");
    assert.equal(under.excludedLayers.length, 1, "the dialog is named as left out");
    assert.match(under.excludedLayers[0]!.reasonNl, /^dialoog/);

    // A sticky header further down the page, off screen at the top: what scrolls under it is still looked at.
    await page.setContent(PAGE(`${filler(20)}<section><div class="kop" style="height: 240px">Tweede deel</div>${filler(30)}</section>`));
    const later = await textUnderFixedLayers(page);
    assert.ok(later.lines.some((line) => line.outcome === "lost" && line.coveredAt > 0), JSON.stringify(later.lines.slice(0, 3)));
  } finally {
    await page.context().close();
  }
});

test("S5: text in an app shell that scrolls on its own, or a line taller than the window, is not measured", async () => {
  const page = await open({ width: 320, height: 400 });
  try {
    await page.setContent(PAGE(`<main style="height: 100vh; overflow: auto">${filler(40)}</main><div class="balk"><button>Menu</button></div>`, "html, body { height: 100% } body { overflow: hidden }"));
    const shell = await textUnderFixedLayers(page);
    assert.ok(shell.lines.length > 0);
    // body overflow hidden is a scroll lock of the window, but the text scrolls in main.
    assert.ok(shell.lines.every((line) => line.outcome === "notMeasured" && /main, dat zelf scrolt/.test(line.reasonNl!)), JSON.stringify(shell.lines.map((line) => [line.outcome, line.reasonNl])));

    await page.setContent(PAGE(`<p style="font-size: 380px; line-height: 1.2; margin: 0">X</p><div style="height: 1000px"></div><button class="chat">Chat met ons</button>`));
    const tall = await textUnderFixedLayers(page);
    const line = tall.lines.find((entry) => entry.text === "X");
    assert.equal(line?.outcome, "notMeasured", JSON.stringify(tall.lines));
    assert.match(line!.reasonNl!, /hoger dan het venster/);
  } finally {
    await page.context().close();
  }
});

test("each small target gets scroll positions of its own, also far down a long page", async () => {
  const page = await open({ width: 320, height: 400 });
  try {
    await page.setContent(PAGE(`${filler(600)}<p><a href="/diep" style="font-size: 12px">Diep</a></p>${filler(20)}<button class="chat">Chat met ons</button>`));
    const targets = await call<Target[]>(page, "targetSizes", { followScroll: true });
    const deep = targets.find((target) => target.text === "Diep")!;
    assert.ok(deep.scroll!.places.length >= 20, `positions where the link is in view: ${deep.scroll!.places.length}`);
    assert.ok(deep.scroll!.places.every((place) => place.scrollY <= deep.box.y && place.scrollY >= deep.box.y + deep.box.height - 400));
  } finally {
    await page.context().close();
  }
});

test("every measurement that scrolls puts the window back where it stood, also halfway a page with a sticky header", async () => {
  const page = await open({ width: 320, height: 400 });
  try {
    await page.setContent(PAGE(`<div class="kop"><a href="/k" style="font-size: 12px">Kop</a></div>${filler(60)}<p><a href="/a" style="font-size: 12px">Klein</a></p><button class="chat">Chat met ons</button>`));
    await page.evaluate(() => window.scrollTo({ top: 300, behavior: "instant" }));
    const targets = await call<Target[]>(page, "targetSizes", { followScroll: true });
    assert.equal(await page.evaluate(() => window.scrollY), 300);
    const kop = targets.find((target) => target.text === "Kop")!;
    assert.equal(kop.pinned?.position, "sticky");
    assert.equal(kop.scroll?.scrollY, 300);
    assert.ok(kop.scroll!.places.every((place) => place.box !== undefined), "a target in a sticky layer has its own box at each position");
    const under: TextUnderFixedLayers = await textUnderFixedLayers(page);
    assert.equal(await page.evaluate(() => window.scrollY), 300);
    assert.equal(under.scrollY, 300);
    assert.ok(under.lines.filter((line) => line.coveredAt === 300 && line.layer.position === "sticky").every((line) => line.outcome === "readable" && line.clearsAt! < 300), "the sticky header covers what scrolled under it, and scrolling back shows it");
    await overlays(page);
    assert.equal(await page.evaluate(() => window.scrollY), 300);
  } finally {
    await page.context().close();
  }
});
