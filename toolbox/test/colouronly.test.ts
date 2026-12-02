import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { INPAGE_PATH, launchBrowser } from "../src/browser/session.ts";
import { alternates, colourOnly, colourPair, type ColourOnlyReport } from "../src/instruments/colouronly.ts";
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

test("a pair is a row when the colours differ and are under 3 to 1 in some kind of vision", () => {
  const group = { selector: "ul > li > img", kind: "part" as const, inGroup: 2, coloursInGroup: 2 };
  const unit = (text: string) => ({ where: text, text });
  const close = VISIONS.map((vision) => ratiosOf(vision, side("#2e7d32"), side("#3c8a2e")));
  const pair = colourPair(group, unit("Glazen potten"), unit("Snoeiafval"), close);
  assert.ok(pair);
  assert.equal(pair.by, "ink");
  assert.deepEqual([pair.first.colour, pair.second.colour], ["#2e7d32", "#3c8a2e"]);
  assert.ok(pair.ratio < 1.3 && pair.ratio >= 1.1, `ratio ${pair.ratio}`);
  // Black and white: 21 to 1, in every kind of vision.
  assert.equal(colourPair(group, unit("a"), unit("b"), VISIONS.map((vision) => ratiosOf(vision, side("#000000"), side("#ffffff")))), null);
  // Painted the same: no difference in colour at all.
  assert.equal(colourPair(group, unit("a"), unit("b"), VISIONS.map((vision) => ratiosOf(vision, side("#2e7d32"), side("#2e7d33")))), null);
  // Far apart as everybody sees them, close in one kind of vision: still a row, with that vision.
  const visions = VISIONS.map((vision) => ratiosOf(vision, side("#000000"), side(vision === "protanopia" ? "#111111" : "#ffffff")));
  const simulated = colourPair(group, unit("a"), unit("b"), visions);
  assert.equal(simulated?.lowest.vision, "protanopia");
  assert.equal(simulated?.ratio, 21);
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
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await page.route("http://loep.test/**", (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://loep.test/");
  const report = await colourOnly(page);
  await context.close();
  assert.deepEqual([...new Set(report.pairs.map((pair) => pair.selector))], ["ul.status > li > span.dot"], JSON.stringify(report, null, 1));
  assert.deepEqual([report.pairs[0]!.first.text, report.pairs[0]!.second.text], ["Server A", "Server B"]);
  assert.equal(report.pairs[0]!.by, "background");
  assert.equal(report.skipped.alternating, 1, "the rows of the table are striped");
});
