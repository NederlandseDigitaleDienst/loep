import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { PNG } from "pngjs";
import type { Browser, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { INPAGE_PATH, launchBrowser } from "../src/browser/session.ts";
import { alternates, colourOnly, colourPair, differingColours, fillsBox, sameSilhouette, silhouetteOf, type ColourOnlyReport } from "../src/instruments/colouronly.ts";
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
  // A second origin, andere.test, serves pictures without CORS: the page cannot read them, as with an SVG from a CDN.
  await page.route(/^http:\/\/(loep|andere)\.test\//, (route) => {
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

test("a pair is a row whenever the colours differ, and says whether it is under 3 to 1 as everybody sees them", () => {
  const group = { selector: "ul > li > img", kind: "part" as const, inGroup: 2, coloursInGroup: 2 };
  const unit = (text: string) => ({ where: text, text });
  const close = VISIONS.map((vision) => ratiosOf(vision, side("#2e7d32"), side("#3c8a2e")));
  const pair = colourPair(group, unit("Glazen potten"), unit("Snoeiafval"), close);
  assert.ok(pair);
  assert.equal(pair.by, "ink");
  assert.deepEqual([pair.first.colour, pair.second.colour], ["#2e7d32", "#3c8a2e"]);
  assert.ok(pair.ratio < 1.3 && pair.ratio >= 1.1, `ratio ${pair.ratio}`);
  assert.equal(pair.below, true);
  // Black and white: 21 to 1 apart in lightness. Still a row: a meaning carried by colour needs a second cue at any ratio.
  const far = colourPair(group, unit("a"), unit("b"), VISIONS.map((vision) => ratiosOf(vision, side("#000000"), side("#ffffff"))));
  assert.equal(far?.below, false);
  assert.equal(far?.ratio, 21);
  // Painted the same: no difference in colour at all.
  assert.equal(colourPair(group, unit("a"), unit("b"), VISIONS.map((vision) => ratiosOf(vision, side("#2e7d32"), side("#2e7d33")))), null);
  // Far apart as everybody sees them, close in one kind of vision: a row with that vision, not under 3 to 1.
  const visions = VISIONS.map((vision) => ratiosOf(vision, side("#000000"), side(vision === "protanopia" ? "#111111" : "#ffffff")));
  const simulated = colourPair(group, unit("a"), unit("b"), visions);
  assert.equal(simulated?.lowest.vision, "protanopia");
  assert.equal(simulated?.ratio, 21);
  assert.equal(simulated?.below, false);
});

test("a silhouette is the same shape when few pixels are drawn by only one of the two", () => {
  const picture = (draw: (x: number, y: number) => boolean, colour: [number, number, number]): PNG => {
    const png = new PNG({ width: 20, height: 20 });
    for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) png.data.set([...(draw(x, y) ? colour : [255, 255, 255]), 255], (y * 20 + x) * 4);
    return png;
  };
  const box = { x: 0, y: 0, width: 20, height: 20 };
  const square = (x: number, y: number): boolean => x >= 4 && x < 16 && y >= 4 && y < 16;
  const circle = (x: number, y: number): boolean => (x - 10) ** 2 + (y - 10) ** 2 < 36;
  const red = silhouetteOf(picture(square, [200, 0, 0]), box, { ink: "#c80000", background: "#ffffff" });
  const green = silhouetteOf(picture(square, [0, 150, 0]), box, { ink: "#009600", background: "#ffffff" });
  const round = silhouetteOf(picture(circle, [0, 150, 0]), box, { ink: "#009600", background: "#ffffff" });
  assert.equal(sameSilhouette(red, green), true);
  assert.equal(sameSilhouette(red, round), false);
  // A filled circle with an "i" cut out against one with a "!": nearly the same pixels, another sign.
  const disc = (x: number, y: number): boolean => (x - 10) ** 2 + (y - 10) ** 2 < 64;
  const info = (x: number, y: number): boolean => disc(x, y) && !(x >= 9 && x < 11 && ((y >= 4 && y < 6) || (y >= 8 && y < 16)));
  const warning = (x: number, y: number): boolean => disc(x, y) && !(x >= 9 && x < 11 && ((y >= 4 && y < 12) || (y >= 13 && y < 15)));
  const blue = { ink: "#1565c0", background: "#ffffff" };
  assert.equal(sameSilhouette(silhouetteOf(picture(info, [21, 101, 192]), box, blue), silhouetteOf(picture(warning, [21, 101, 192]), box, blue)), false);
  // A photo fills its box: two photos are two pictures, not one drawing in two colours.
  assert.equal(fillsBox(silhouetteOf(picture(() => true, [90, 120, 60]), box, { ink: "#5a783c", background: "#ffffff" })), true);
  assert.equal(fillsBox(red), false);
});

test("colours are read where both drawings are solid, not on soft edges or where only one draws", () => {
  // Two pictures side by side in one image of 40 by 20: the left box at x 0, the right box at x 20.
  const image = (left: (x: number, y: number) => number[], right: (x: number, y: number) => number[]): PNG => {
    const png = new PNG({ width: 40, height: 20 });
    for (let y = 0; y < 20; y++) for (let x = 0; x < 40; x++) png.data.set([...(x < 20 ? left(x, y) : right(x - 20, y)), 255], (y * 40 + x) * 4);
    return png;
  };
  const [a, b] = [{ x: 0, y: 0, width: 20, height: 20 }, { x: 20, y: 0, width: 20, height: 20 }];
  const white = [255, 255, 255];
  const grey = { ink: "#333333", background: "#ffffff" };
  // A line two pixels high, the second one a fraction lower: its edges are blends of grey and white.
  const sharp = (x: number, y: number): number[] => (y === 9 || y === 10 ? [51, 51, 51] : white);
  const soft = (x: number, y: number): number[] => (y === 9 ? [120, 120, 120] : y === 10 ? [51, 51, 51] : y === 11 ? [190, 190, 190] : white);
  assert.equal(differingColours(image(sharp, soft), a, b, grey, grey), null);
  // A dot that only one of them draws.
  const dot = (x: number, y: number): number[] => (x >= 12 && x < 18 && y >= 2 && y < 8 ? [211, 47, 47] : sharp(x, y));
  assert.equal(differingColours(image(sharp, dot), a, b, grey, { ink: "#333333", background: "#ffffff" }), null);
  // A black outline with a yellow or a green lid.
  const bin = (lid: number[]) => (x: number, y: number): number[] => (x === 3 || x === 16 || y === 3 || y === 16 ? [0, 0, 0] : x > 3 && x < 16 && y > 3 && y < 16 ? lid : white);
  const black = { ink: "#000000", background: "#ffffff" };
  assert.deepEqual(differingColours(image(bin([255, 214, 0]), bin([46, 125, 50])), a, b, black, black), ["#ffd600", "#2e7d32"]);
});

test("Lindewaard: after typing in the waste guide the bins differ only in colour, glass and garden waste about 1.2 to 1", async () => {
  const { report, close } = await opened(fixture.origins.defect, "/afval.html", typeInGuide);
  await close();
  const bins = report.groups.filter((group) => group.selector.includes("img.afval-bak"));
  assert.equal(bins.length, 1, JSON.stringify(report, null, 1));
  const [group] = bins;
  assert.equal(group!.selector, "ul.afvalwijzer-resultaten > li > img.afval-bak");
  assert.equal(group!.kind, "part");
  assert.equal(group!.coloursInGroup, 5, "five bins, the two kinds of chemical waste share one");
  assert.equal(group!.members.length, 5);
  const colourOf = (text: string): string | undefined => group!.members.find((member) => member.text === text)?.colour;
  assert.deepEqual([colourOf("Glazen potten"), colourOf("Snoeiafval")], ["#2e7d32", "#3c8a2e"], "glass and garden waste are both green");
  assert.ok(group!.ratio < 1.5, `ratio ${group!.ratio}`);
  assert.equal(group!.below, true);
});

test("Berkenveen: the same results name the bin in text, and nothing differs only in colour on that page", async () => {
  const { report, close } = await opened(fixture.origins.clean, "/afval.html", typeInGuide);
  await close();
  assert.deepEqual(report.groups, []);
  assert.ok(report.skipped.decorative >= 1, "the bins are marked decorative next to their name in text");
  assert.ok(report.groupsCompared > 5);
});

test("Lindewaard: before typing there are no results to compare on the waste page", async () => {
  const { report, close } = await opened(fixture.origins.defect, "/afval.html");
  await close();
  assert.equal(report.groups.filter((group) => group.selector.includes("afval-bak")).length, 0);
});

test("no page of either test site has repeated items that differ only in colour on load", async () => {
  for (const [origin, site] of [[fixture.origins.defect, "lindewaard"], [fixture.origins.clean, "berkenveen"]] as const) {
    const pages = readdirSync(join(import.meta.dirname, "..", "fixtures", "sites", site)).filter((name) => name.endsWith(".html"));
    for (const name of pages) {
      const { report, close } = await opened(origin, `/${name}`);
      await close();
      assert.deepEqual(report.groups, [], `${site}/${name}: ${JSON.stringify(report.groups, null, 1)}`);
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
  assert.deepEqual(report.groups.map((group) => group.selector), ["ul.status > li > span.dot"], JSON.stringify(report, null, 1));
  assert.deepEqual(report.groups[0]!.closest, ["Server A", "Server B"]);
  assert.equal(report.groups[0]!.by, "background");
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
  assert.deepEqual(report.groups, [], JSON.stringify(report.groups, null, 1));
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
  const selectors = report.groups.map((group) => group.selector).sort();
  assert.deepEqual(selectors, ["ul.pseudo > li > span.voor", "ul.zelfde > li > span.ico"], JSON.stringify(report, null, 1));
  assert.deepEqual(report.groups.find((group) => group.selector.startsWith("ul.pseudo"))!.members.map((member) => member.text), ["Een", "Twee"], "the round one is another shape");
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
  assert.deepEqual(report.groups.map((group) => group.selector), ["ul.zelfde > li > img.bak"], JSON.stringify(report, null, 1));
});

test("a group under something fixed is a gap in the measurement, not a pass", async () => {
  const dot = (colour: string): string => `<span class="dot" style="display:inline-block;width:12px;height:12px;background:${colour}"></span>`;
  const html = `<!doctype html><html lang="nl"><body style="font: 16px sans-serif">
    <div style="position:fixed;inset:0;background:#ffffff;z-index:10">Laag over alles</div>
    <main><ul class="status"><li>${dot("#d32f2f")} A</li><li>${dot("#388e3c")} B</li></ul></main>
  </body></html>`;
  const report = await ownPage(html);
  assert.deepEqual(report.groups, []);
  assert.equal(report.skipped.notInView, 1);
});

test("groups in the main content go first, and a group further out does not measure the same icons again", async () => {
  const dot = (colour: string): string => `<span class="dot" style="display:inline-block;width:12px;height:12px;background:${colour}"></span>`;
  const header = Array.from({ length: 9 }, (_, index) => `<ul class="kop${index}"><li>${dot("#d32f2f")} A</li><li>${dot("#388e3c")} B</li></ul>`).join("");
  const card = `<div class="kaart"><ul class="regels"><li>${dot("#d32f2f")} A</li><li>${dot("#388e3c")} B</li></ul></div>`;
  const html = `<!doctype html><html lang="nl"><body style="font: 16px sans-serif"><header>${header}</header>
    <main><div class="kaarten">${card}${card}</div></main></body></html>`;
  const report = await ownPage(html, {}, { width: 1280, height: 1200 });
  const selectors = report.groups.map((group) => group.selector);
  assert.equal(selectors.filter((selector) => selector === "ul.regels > li > span.dot").length, 2, JSON.stringify(selectors));
  assert.ok(!selectors.some((selector) => selector.startsWith("div.kaarten")), "the dots of the cards are measured in their own lists");
  assert.equal(report.skipped.overLimit, 3, "two lists in main and six of the nine in the header make eight");
});

test("a thin line icon in black and one in yellow, drawn in an SVG of another origin, are the same shape", async () => {
  const ring = (colour: string): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5" fill="none" stroke="${colour}" stroke-width="1.5"/></svg>`;
  const cross = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M3 3l10 10M13 3L3 13" stroke="#000000" stroke-width="1.5"/></svg>';
  const image = (file: string): string => `<img class="ico" src="http://andere.test${file}" width="16" height="16">`;
  const html = `<!doctype html><html lang="nl"><body style="font: 16px sans-serif"><main>
    <ul class="zelfde"><li>${image("/zwart.svg")} Een</li><li>${image("/geel.svg")} Twee</li></ul>
    <ul class="anders"><li>${image("/zwart.svg")} Een</li><li>${image("/kruis.svg")} Twee</li></ul>
  </main></body></html>`;
  const report = await ownPage(html, { "/zwart.svg": { type: "image/svg+xml", body: ring("#000000") }, "/geel.svg": { type: "image/svg+xml", body: ring("#ffd600") }, "/kruis.svg": { type: "image/svg+xml", body: cross } });
  assert.deepEqual(report.groups.map((group) => group.selector), ["ul.zelfde > li > img.ico"], JSON.stringify(report, null, 1));
  assert.equal(report.groups[0]!.below, false, "black against yellow is far apart in lightness, and still a row");
});

test("photos of the same size are two pictures, and two flat swatches of one size differ only in colour", async () => {
  const photo = (colour: [number, number, number]): Buffer => {
    const image = new PNG({ width: 120, height: 80 });
    for (let y = 0; y < 80; y++) for (let x = 0; x < 120; x++) image.data.set([colour[0] + (x % 7), colour[1] + (y % 5), colour[2], 255], (y * 120 + x) * 4);
    return PNG.sync.write(image);
  };
  const small = (colour: [number, number, number]): Buffer => {
    const image = new PNG({ width: 20, height: 20 });
    for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) image.data.set([...colour, 255], (y * 20 + x) * 4);
    return PNG.sync.write(image);
  };
  const html = `<!doctype html><html lang="nl"><body style="font: 16px sans-serif"><main>
    <ul class="nieuws"><li><img class="foto" src="/a.png" width="120" height="80"> Een</li><li><img class="foto" src="/b.png" width="120" height="80"> Twee</li></ul>
    <ul class="duim"><li><img class="foto" src="/c.png" width="20" height="20"> Een</li><li><img class="foto" src="/d.png" width="20" height="20"> Twee</li></ul>
  </main></body></html>`;
  const report = await ownPage(html, { "/a.png": { type: "image/png", body: photo([120, 90, 40]) }, "/b.png": { type: "image/png", body: photo([40, 90, 120]) }, "/c.png": { type: "image/png", body: small([120, 90, 40]) }, "/d.png": { type: "image/png", body: small([40, 90, 120]) } });
  assert.deepEqual(report.groups.map((group) => [group.selector, group.by]), [["ul.duim > li > img.foto", "background"]], JSON.stringify(report.groups, null, 1));
  assert.equal(report.skipped.photos, 1, "the photos: information, counted once for the group");
  assert.deepEqual(report.photoGroups, ["ul.nieuws > li > img.foto"]);
  assert.equal(report.skipped.unshaped, 0);
});

test("the same line icon a fraction of a pixel lower, in a link of another colour, is not a difference in colour", async () => {
  const line = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M2 8h12M8 2v12" stroke="#333333" stroke-width="1.5" fill="none"/></svg>';
  const item = (colour: string, shift: string, text: string): string => `<li><a class="link" href="#${text}" style="color:${colour}">${text} <img class="ico" src="http://andere.test/lijn.svg" width="16" height="16" style="position:relative;top:${shift}"></a></li>`;
  const html = `<!doctype html><html lang="nl"><body style="font: 16px sans-serif"><main>
    <ul class="links">${item("#1565c0", "0.3px", "Een")}${item("#6a1b9a", "0.7px", "Twee")}</ul>
  </main></body></html>`;
  const report = await ownPage(html, { "/lijn.svg": { type: "image/svg+xml", body: line } });
  assert.deepEqual(report.groups.filter((group) => group.selector.includes("img.ico")), [], JSON.stringify(report.groups, null, 1));
  assert.ok(report.groupsMeasured >= 1, "the icons were pictured and compared");
});

test("a bell with a red dot for something unread and one without are not a difference in colour only", async () => {
  const bell = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M8 2c-3 0-4 2-4 5v3l-1 2h10l-1-2V7c0-3-1-5-4-5z" fill="#333333"/></svg>';
  const html = `<!doctype html><html lang="nl"><head><style>
    .bel { display: inline-block; position: relative; width: 24px; height: 24px; background: url(http://andere.test/bel.svg) center / 16px no-repeat }
    .bel::after { content: ""; position: absolute; top: 4px; right: 4px; width: 6px; height: 6px; border-radius: 3px; background: #ffffff }
    .bel.nieuw::after { background: #d32f2f }
  </style></head><body style="font: 16px sans-serif"><main>
    <ul class="meldingen"><li><span class="bel nieuw"></span> Een</li><li><span class="bel"></span> Twee</li></ul>
  </main></body></html>`;
  const report = await ownPage(html, { "/bel.svg": { type: "image/svg+xml", body: bell } });
  assert.deepEqual(report.groups, [], JSON.stringify(report.groups, null, 1));
  assert.equal(report.groupsMeasured, 1, "the bells were pictured and compared");
});

test("two bins with a black outline and a yellow or a green lid are the same shape", async () => {
  const bin = (lid: [number, number, number]): Buffer => {
    const image = new PNG({ width: 16, height: 16 });
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const outline = (y === 3 || y === 14) && x >= 3 && x <= 12 ? true : (x === 3 || x === 12) && y >= 3 && y <= 14;
        const inside = x > 3 && x < 12 && y > 3 && y < 14;
        image.data.set(outline ? [0, 0, 0, 255] : inside ? [...lid, 255] : [255, 255, 255, 0], (y * 16 + x) * 4);
      }
    }
    return PNG.sync.write(image);
  };
  const image = (file: string): string => `<img class="bak" src="${file}" width="16" height="16">`;
  const html = `<!doctype html><html lang="nl"><body style="font: 16px sans-serif"><main>
    <ul class="bakken"><li>${image("/geel.png")} Plastic</li><li>${image("/groen.png")} Groente</li></ul>
  </main></body></html>`;
  const report = await ownPage(html, { "/geel.png": { type: "image/png", body: bin([255, 214, 0]) }, "/groen.png": { type: "image/png", body: bin([46, 125, 50]) } });
  assert.deepEqual(report.groups.map((group) => group.selector), ["ul.bakken > li > img.bak"], JSON.stringify(report, null, 1));
  assert.equal(report.skipped.unshaped, 0);
});

test("an icon with pointer-events: none is in view", async () => {
  const dot = (colour: string): string => `<span class="dot" style="display:inline-block;width:12px;height:12px;pointer-events:none;background:${colour}"></span>`;
  const html = `<!doctype html><html lang="nl"><body style="font: 16px sans-serif"><main>
    <ul class="status"><li>${dot("#d32f2f")} A</li><li>${dot("#388e3c")} B</li></ul>
  </main></body></html>`;
  const report = await ownPage(html);
  assert.deepEqual(report.groups.map((group) => group.selector), ["ul.status > li > span.dot"], JSON.stringify(report, null, 1));
  assert.equal(report.skipped.notInView, 0);
});

test("large items with the same picture are compared, the picture being one file", async () => {
  const day = (colour: string): string => `<li class="dag" style="display:block;width:200px;height:90px;background:${colour}"><img src="/zon.png" width="80" height="80"> Open</li>`;
  const sun = new PNG({ width: 80, height: 80 });
  for (let y = 0; y < 80; y++) for (let x = 0; x < 80; x++) sun.data.set([200 + (x % 30), 160 + (y % 40), 40, 255], (y * 80 + x) * 4);
  const html = `<!doctype html><html lang="nl"><body style="font: 16px sans-serif"><main>
    <ul class="dagen">${day("#c8e6c9")}${day("#ffcdd2")}</ul>
  </main></body></html>`;
  const report = await ownPage(html, { "/zon.png": { type: "image/png", body: PNG.sync.write(sun) } });
  assert.ok(report.groups.some((group) => group.selector === "ul.dagen > li.dag" && group.kind === "item"), JSON.stringify(report, null, 1));
  assert.equal(report.skipped.unshaped, 0);
});

test("an icon under a link stretched over its own card is in view", async () => {
  const card = (colour: string, text: string): string => `<li class="kaart" style="position:relative;padding:8px"><span class="dot" style="display:inline-block;width:12px;height:12px;background:${colour}"></span> <a href="#${text}" style="position:static">${text}</a></li>`;
  const html = `<!doctype html><html lang="nl"><head><style>.kaart a::after { content: ""; position: absolute; inset: 0 }</style></head><body style="font: 16px sans-serif"><main>
    <ul class="kaarten">${card("#d32f2f", "Een")}${card("#388e3c", "Twee")}</ul>
  </main></body></html>`;
  const report = await ownPage(html);
  assert.deepEqual(report.groups.map((group) => group.selector), ["ul.kaarten > li.kaart > span.dot"], JSON.stringify(report, null, 1));
  assert.equal(report.skipped.notInView, 0);
});

test("an SVG that does not answer stops being waited for after three seconds", async () => {
  const html = `<!doctype html><html lang="nl"><body style="font: 16px sans-serif"><main>
    <ul class="lijst"><li><span class="ico" style="display:inline-block;width:16px;height:16px;background:url(/hangt.svg) #c62828"></span> Een</li><li><span class="ico" style="display:inline-block;width:16px;height:16px;background:url(/hangt.svg) #2e7d32"></span> Twee</li></ul>
  </main></body></html>`;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  // The picture never answers; the page itself does.
  await page.route("http://loep.test/hangt.svg", () => undefined);
  await page.route("http://loep.test/", (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://loep.test/", { waitUntil: "domcontentloaded" });
  const started = Date.now();
  const report = await colourOnly(page);
  await context.close();
  assert.ok(Date.now() - started < 15_000, `took ${Date.now() - started} ms`);
  assert.ok(report.groupsCompared >= 1);
});
