import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { PNG } from "pngjs";
import type { Browser, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { INPAGE_PATH, launchBrowser } from "../src/browser/session.ts";
import { alternates, colourOnly, colourPair, sameSilhouette, silhouetteOf, type ColourOnlyReport } from "../src/instruments/colouronly.ts";
import { ratiosOf, VISIONS } from "../src/instruments/distinct.ts";

const dir = mkdtempSync(join(tmpdir(), "loep-colouronly-"));
let fixture: FixtureServer;
let browser: Browser;

before(async () => {
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(dir, "server.log") });
  browser = await launchBrowser();
});

after(async () => {
  await browser.close();
  await fixture.close();
  rmSync(dir, { recursive: true, force: true });
});

async function opened(origin: string, path: string, act?: (page: Page) => Promise<void>): Promise<{ report: ColourOnlyReport; close: () => Promise<void> }> {
  // A plain context: the waste guide searches with a POST that only reads, which a context of loep refuses without a read rule.
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await page.goto(`${origin}${path}`, { waitUntil: "load" });
  // The cookie notice is closed, as the sweep closes it before measuring.
  const notice = page.locator('#cookiemelding button[data-keuze="alles"]');
  if (await notice.isVisible()) await notice.click();
  if (act) await act(page);
  return { report: await colourOnly(page), close: () => context.close() };
}

/** A page of its own, served at an address so that its pictures load as they do on a site. */
async function ownPage(html: string, files: Record<string, { type: string; body: string | Buffer }> = {}, size = { width: 1280, height: 800 }): Promise<ColourOnlyReport> {
  const context = await browser.newContext({ viewport: size });
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await page.route("http://loep.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = files[path];
    return route.fulfill(file ? { contentType: file.type, body: file.body } : { contentType: "text/html", body: html });
  });
  await page.goto("http://loep.test/");
  try {
    return await colourOnly(page);
  } finally {
    await context.close();
  }
}

/** Type in "Waar moet het heen?" a word that matches nothing: the guide then shows every kind of waste with its bin. */
const typeInGuide = async (page: Page): Promise<void> => {
  await page.fill("#afvalzoeker", "xyz");
  await page.waitForFunction(() => document.querySelectorAll(".afvalwijzer-resultaten li").length === 6);
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>(".afvalwijzer-resultaten img")].every((image) => image.complete && image.naturalWidth > 0));
};

const side = (ink: string) => ({ ink, background: "#ffffff", edge: "#ffffff" });

test("colours that alternate from item to item are stripes, not meaning", () => {
  assert.equal(alternates(["a", "b", "a", "b"]), true);
  assert.equal(alternates(["a", "b", "a"]), true);
  assert.equal(alternates(["a", "b"]), false, "two items say nothing about a pattern");
  assert.equal(alternates(["a", "b", "b", "a"]), false);
  assert.equal(alternates(["a", "b", "c"]), false);
});

test("a pair is a row whenever the colours differ, and says whether it is under 3 to 1 in some kind of vision", () => {
  const group = { selector: "ul > li > img", kind: "part" as const, inGroup: 2, coloursInGroup: 2 };
  const unit = (text: string) => ({ where: text, text });
  const close = VISIONS.map((vision) => ratiosOf(vision, side("#2e7d32"), side("#3c8a2e")));
  const pair = colourPair(group, unit("Glazen potten"), unit("Snoeiafval"), close);
  assert.ok(pair);
  assert.equal(pair.by, "ink");
  assert.deepEqual([pair.first.colour, pair.second.colour], ["#2e7d32", "#3c8a2e"]);
  assert.ok(pair.ratio < 1.3 && pair.ratio >= 1.1, `ratio ${pair.ratio}`);
  assert.equal(pair.below, true);
  // Black and white: 21 to 1 in every kind of vision, and still a meaning carried by colour alone.
  const far = colourPair(group, unit("a"), unit("b"), VISIONS.map((vision) => ratiosOf(vision, side("#000000"), side("#ffffff"))));
  assert.equal(far?.below, false);
  assert.equal(far?.ratio, 21);
  // Painted the same: no difference in colour at all.
  assert.equal(colourPair(group, unit("a"), unit("b"), VISIONS.map((vision) => ratiosOf(vision, side("#2e7d32"), side("#2e7d33")))), null);
  // Far apart as everybody sees them, close in one kind of vision: still a row, with that vision.
  const visions = VISIONS.map((vision) => ratiosOf(vision, side("#000000"), side(vision === "protanopia" ? "#111111" : "#ffffff")));
  const simulated = colourPair(group, unit("a"), unit("b"), visions);
  assert.equal(simulated?.lowest.vision, "protanopia");
  assert.equal(simulated?.ratio, 21);
  assert.equal(simulated?.below, true);
});

test("a silhouette is the same shape when it overlaps for most of what either draws", () => {
  const picture = (draw: (x: number, y: number) => boolean, colour: [number, number, number]): PNG => {
    const png = new PNG({ width: 20, height: 20 });
    for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) png.data.set([...(draw(x, y) ? colour : [255, 255, 255]), 255], (y * 20 + x) * 4);
    return png;
  };
  const box = { x: 0, y: 0, width: 20, height: 20 };
  const square = (x: number, y: number): boolean => x >= 4 && x < 16 && y >= 4 && y < 16;
  const circle = (x: number, y: number): boolean => (x - 10) ** 2 + (y - 10) ** 2 < 36;
  const red = silhouetteOf(picture(square, [200, 0, 0]), box, "#ffffff");
  const green = silhouetteOf(picture(square, [0, 150, 0]), box, "#ffffff");
  const round = silhouetteOf(picture(circle, [0, 150, 0]), box, "#ffffff");
  assert.equal(sameSilhouette(red, green), true);
  assert.equal(sameSilhouette(red, round), false);
});

test("Lindewaard: after typing in the waste guide the bins differ only in colour, glass and garden waste about 1.2 to 1", async () => {
  const { report, close } = await opened(fixture.origins.defect, "/afval.html", typeInGuide);
  await close();
  const bins = report.pairs.filter((pair) => pair.selector.includes("img.afval-bak"));
  assert.ok(bins.length > 0, JSON.stringify(report, null, 1));
  assert.ok(bins.every((pair) => pair.selector === "ul.afvalwijzer-resultaten > li > img.afval-bak" && pair.kind === "part"));
  const greens = report.pairs.find((pair) => [pair.first.text, pair.second.text].sort().join("|") === "Glazen potten|Snoeiafval");
  assert.ok(greens, `glass against garden waste: ${JSON.stringify(bins)}`);
  assert.ok(greens.ratio < 1.5, `ratio ${greens.ratio}`);
  assert.deepEqual([greens.first.colour, greens.second.colour].sort(), ["#2e7d32", "#3c8a2e"]);
  assert.equal(bins[0]!.coloursInGroup, 5, "five bins, the two kinds of chemical waste share one");
});

test("Berkenveen: the same results name the bin in text, and nothing differs only in colour on that page", async () => {
  const { report, close } = await opened(fixture.origins.clean, "/afval.html", typeInGuide);
  await close();
  assert.deepEqual(report.pairs, []);
  assert.ok(report.skipped.decorative >= 1, "the bins are marked decorative next to their name in text");
  assert.ok(report.groupsCompared > 5);
});

test("Lindewaard: before typing there are no results to compare on the waste page", async () => {
  const { report, close } = await opened(fixture.origins.defect, "/afval.html");
  await close();
  assert.equal(report.pairs.filter((pair) => pair.selector.includes("afval-bak")).length, 0);
});

test("no page of either test site has repeated items that differ only in colour on load", async () => {
  for (const [origin, site] of [[fixture.origins.defect, "lindewaard"], [fixture.origins.clean, "berkenveen"]] as const) {
    const pages = readdirSync(join(import.meta.dirname, "..", "fixtures", "sites", site)).filter((name) => name.endsWith(".html"));
    for (const name of pages) {
      const { report, close } = await opened(origin, `/${name}`);
      await close();
      assert.deepEqual(report.pairs, [], `${site}/${name}: ${JSON.stringify(report.pairs, null, 1)}`);
    }
  }
});

test("status dots without text are found; zebra rows, named icons and a current item marked with aria are not", async () => {
  const dot = (colour: string): string => `<span class="dot" style="display:inline-block;width:12px;height:12px;border-radius:6px;background:${colour}"></span>`;
  const icon = (name: string, colour: string): string => `<svg class="ico" width="20" height="20" role="img" aria-label="${name}"><circle cx="10" cy="10" r="8" fill="${colour}"/></svg>`;
  const rows = [0, 1, 2, 3].map((index) => `<tr style="background:${index % 2 ? "#eeeeee" : "#ffffff"}"><td>Open</td></tr>`).join("");
  const html = `<!doctype html><html lang="nl"><body style="font: 16px sans-serif">
    <ul class="status"><li>${dot("#d32f2f")} Server A</li><li>${dot("#388e3c")} Server B</li></ul>
    <table class="rooster"><tbody>${rows}</tbody></table>
    <ul class="soorten"><li>${icon("Goed", "#2e7d32")} Een</li><li>${icon("Fout", "#c62828")} Twee</li></ul>
    <nav><a class="item" href="#a" aria-current="page" style="color:#1565c0">Menu</a> <a class="item" href="#b" style="color:#333333">Menu</a></nav>
  </body></html>`;
  const report = await ownPage(html);
  assert.deepEqual([...new Set(report.pairs.map((pair) => pair.selector))], ["ul.status > li > span.dot"], JSON.stringify(report, null, 1));
  assert.deepEqual([report.pairs[0]!.first.text, report.pairs[0]!.second.text], ["Server A", "Server B"]);
  assert.equal(report.pairs[0]!.by, "background");
  assert.equal(report.skipped.alternating, 1, "the rows of the table are striped");
});

const svgFile = (shape: string): { type: string; body: string } => ({ type: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">${shape}</svg>` });
const SQUARE = '<rect x="2" y="2" width="12" height="12"/>';
const ROUND = '<circle cx="8" cy="8" r="6"/>';

test("an icon that takes its colour from the state of its item is not a difference in colour only", async () => {
  const chevron = '<svg class="pijl" width="12" height="12" viewBox="0 0 12 12"><path d="M2 4l4 4 4-4" stroke="currentColor" fill="none" stroke-width="2"/></svg>';
  const html = `<!doctype html><html lang="nl"><body style="font: 16px sans-serif"><main>
    <ul class="menu"><li><a class="link" href="#a" aria-current="page" style="color:#1565c0">Afval ${chevron}</a></li><li><a class="link" href="#b" style="color:#333333">Wonen ${chevron}</a></li></ul>
    <ul class="tabs"><li class="tab tab--active" style="color:#c62828">Rest ${chevron}</li><li class="tab" style="color:#333333">Papier ${chevron}</li></ul>
  </main></body></html>`;
  const report = await ownPage(html);
  assert.deepEqual(report.pairs, [], JSON.stringify(report.pairs, null, 1));
});

test("icons drawn with a mask or a background on ::before are compared by the shape of their picture", async () => {
  const masked = (file: string, colour: string): string => `<span class="ico" style="display:inline-block;width:16px;height:16px;-webkit-mask-image:url(${file});mask-image:url(${file});background:${colour}"></span>`;
  const html = `<!doctype html><html lang="nl"><head><style>
    .voor::before { content: ""; display: inline-block; width: 16px; height: 16px; background: url(/vierkant.svg) }
    .voor.groen::before { background: url(/vierkant-groen.svg) } .voor.rond::before { background: url(/rond.svg) }
  </style></head><body style="font: 16px sans-serif"><main>
    <ul class="zelfde"><li>${masked("/vierkant.svg", "#c62828")} Een</li><li>${masked("/vierkant.svg", "#2e7d32")} Twee</li></ul>
    <ul class="anders"><li>${masked("/vierkant.svg", "#c62828")} Een</li><li>${masked("/rond.svg", "#2e7d32")} Twee</li></ul>
    <ul class="pseudo"><li><span class="voor"></span> Een</li><li><span class="voor groen"></span> Twee</li><li><span class="voor rond"></span> Drie</li></ul>
  </main></body></html>`;
  const report = await ownPage(html, { "/vierkant.svg": svgFile(SQUARE.replace("/>", ' fill="#c62828"/>')), "/vierkant-groen.svg": svgFile(SQUARE.replace("/>", ' fill="#2e7d32"/>')), "/rond.svg": svgFile(ROUND) });
  const selectors = [...new Set(report.pairs.map((pair) => pair.selector))].sort();
  assert.deepEqual(selectors, ["ul.pseudo > li > span.voor", "ul.zelfde > li > span.ico"], JSON.stringify(report, null, 1));
  assert.deepEqual(report.pairs.filter((pair) => pair.selector.startsWith("ul.pseudo")).map((pair) => [pair.first.text, pair.second.text]), [["Een", "Twee"]], "the round one is another shape");
});

test("raster icons of the same size are compared by their silhouette", async () => {
  const png = (draw: (x: number, y: number) => boolean, colour: [number, number, number]): Buffer => {
    const image = new PNG({ width: 16, height: 16 });
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) image.data.set(draw(x, y) ? [...colour, 255] : [255, 255, 255, 0], (y * 16 + x) * 4);
    return PNG.sync.write(image);
  };
  const square = (x: number, y: number): boolean => x >= 2 && x < 14 && y >= 2 && y < 14;
  const round = (x: number, y: number): boolean => (x - 7.5) ** 2 + (y - 7.5) ** 2 < 36;
  const image = (file: string): string => `<img class="bak" src="${file}" width="16" height="16">`;
  const html = `<!doctype html><html lang="nl"><body style="font: 16px sans-serif"><main>
    <ul class="zelfde"><li>${image("/rood.png")} Een</li><li>${image("/groen.png")} Twee</li></ul>
    <ul class="anders"><li>${image("/rood.png")} Een</li><li>${image("/rond.png")} Twee</li></ul>
  </main></body></html>`;
  const report = await ownPage(html, { "/rood.png": { type: "image/png", body: png(square, [198, 40, 40]) }, "/groen.png": { type: "image/png", body: png(square, [46, 125, 50]) }, "/rond.png": { type: "image/png", body: png(round, [46, 125, 50]) } });
  assert.deepEqual([...new Set(report.pairs.map((pair) => pair.selector))], ["ul.zelfde > li > img.bak"], JSON.stringify(report, null, 1));
});

test("a group under something fixed is a gap in the measurement, not a pass", async () => {
  const dot = (colour: string): string => `<span class="dot" style="display:inline-block;width:12px;height:12px;background:${colour}"></span>`;
  const html = `<!doctype html><html lang="nl"><body style="font: 16px sans-serif">
    <div style="position:fixed;inset:0;background:#ffffff;z-index:10">Laag over alles</div>
    <main><ul class="status"><li>${dot("#d32f2f")} A</li><li>${dot("#388e3c")} B</li></ul></main>
  </body></html>`;
  const report = await ownPage(html);
  assert.deepEqual(report.pairs, []);
  assert.equal(report.skipped.notInView, 1);
});

test("groups in the main content go first, and a group further out does not measure the same icons again", async () => {
  const dot = (colour: string): string => `<span class="dot" style="display:inline-block;width:12px;height:12px;background:${colour}"></span>`;
  const header = Array.from({ length: 9 }, (_, index) => `<ul class="kop${index}"><li>${dot("#d32f2f")} A</li><li>${dot("#388e3c")} B</li></ul>`).join("");
  const card = `<div class="kaart"><ul class="regels"><li>${dot("#d32f2f")} A</li><li>${dot("#388e3c")} B</li></ul></div>`;
  const html = `<!doctype html><html lang="nl"><body style="font: 16px sans-serif"><header>${header}</header>
    <main><div class="kaarten">${card}${card}</div></main></body></html>`;
  const report = await ownPage(html, {}, { width: 1280, height: 1200 });
  const selectors = report.pairs.map((pair) => pair.selector);
  assert.equal(selectors.filter((selector) => selector === "ul.regels > li > span.dot").length, 2, JSON.stringify(selectors));
  assert.ok(!selectors.some((selector) => selector.startsWith("div.kaarten")), "the dots of the cards are measured in their own lists");
  assert.equal(report.skipped.overLimit, 3, "two lists in main and six of the nine in the header make eight");
});
