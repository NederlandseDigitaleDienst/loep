import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { VIEWPORT_PROBES } from "../src/instruments/overflow.ts";
import { textScaling, textSizes, type TextScaling, type TextSize } from "../src/instruments/textsize.ts";
import { zoom } from "../src/lib/extractors.ts";
import { loadProcedure } from "../src/lib/procedures.ts";
import type { PageData, RunData } from "../src/lib/rundata.ts";

/** Only the text larger (1.4.4), as the sweep measures it: the default font size doubled, against the page at the default size and next to 200% zoom. */

const dir = mkdtempSync(join(tmpdir(), "loep-textscaling-"));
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

async function opened(url: string, options: { viewport?: { width: number; height: number }; deviceScaleFactor?: number } = {}): Promise<Page> {
  const context = await newContext(browser, options);
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await loadPage(page, url);
  return page;
}

/** The two loads of the sweep: the sizes at 200% zoom in the window of the zoom probe, then only the text larger in the default window. */
async function sweepTextScaling(url: string): Promise<{ scaling: TextScaling; atIntro: (element: { path: string[] }) => boolean }> {
  const zoomProbe = VIEWPORT_PROBES.find((probe) => probe.name === "zoom200")!;
  const zoomed = await opened(url, { viewport: zoomProbe.viewport, deviceScaleFactor: zoomProbe.deviceScaleFactor });
  let atZoom: TextSize[];
  try {
    atZoom = await textSizes(zoomed);
  } finally {
    await zoomed.context().close();
  }
  const page = await opened(url);
  try {
    const scaling = await textScaling(page, await textSizes(page), atZoom, join(dir, `textscaling-${Math.random().toString(36).slice(2)}.png`));
    // Which reported elements are the introduction of the key: a path is a selector per document or shadow root.
    const paths = [...scaling.textOnly.newlyClipped, ...scaling.textOnly.textGone].map((element) => element.path);
    const intro = new Set(await page.evaluate((all) => all.filter((path) => path.length === 1 && document.querySelector(path[0]!)?.matches(".inleiding")).map((path) => path.join(" >>> ")), paths));
    return { scaling, atIntro: (element) => intro.has(element.path.join(" >>> ")) };
  } finally {
    await page.context().close();
  }
}

test("1.4.4-inleiding: with only the text larger, the introduction of fixed height on the products page is cut off on Lindewaard", async () => {
  const { scaling, atIntro } = await sweepTextScaling(`${fixture.origins.defect}/producten.html`);
  const intro = scaling.textOnly.newlyClipped.find(atIntro);
  assert.ok(intro, `the introduction is newly clipped: ${JSON.stringify(scaling.textOnly.newlyClipped.map((element) => element.path))}`);
  assert.equal(intro.tag, "p");
  assert.equal(intro.textCut?.lost, true, "lines of the text themselves fall outside the paragraph");
  assert.ok(scaling.blocks > 0 && scaling.doubledByTextOnly > 0, "the site sizes its text in rem: it grows with the default font size");
});

test("1.4.4-inleiding: Berkenveen, whose introduction grows with its text, gives no row", async () => {
  const { scaling, atIntro } = await sweepTextScaling(`${fixture.origins.clean}/producten.html`);
  assert.deepEqual(scaling.textOnly.newlyClipped.filter(atIntro), []);
  assert.deepEqual(scaling.textOnly.textGone.filter(atIntro), []);
  assert.deepEqual(scaling.textOnly.newlyClipped, [], "nothing else on the page is cut off by the larger text either");
});

const page = (label: string, scaling: PageData["textScaling"], clippedAtZoom: { path: string[] }[] = []): PageData =>
  ({ label, dir: `pages/${label}`, item: { url: `https://example.org/${label}`, templateHash: label, kind: "page" }, facts: { counts: { elements: 10 } }, targets: [], zoom200: { visibleControls: [], horizontalScroll: false, offenders: [], clipped: clippedAtZoom }, textScaling: scaling }) as unknown as PageData;

const scaled = (parts: Partial<TextScaling["textOnly"]> = {}, rest: Partial<TextScaling> = {}): TextScaling => ({
  note: "",
  blocks: 10,
  doubledByZoom: 10,
  doubledByTextOnly: 9,
  onlyByTextOnly: [],
  byNeither: [],
  ...rest,
  textOnly: { newlyClipped: [], textGone: [], controlsGone: [], horizontalScroll: false, ...parts },
});

const intro = { tag: "p", text: "Hier vindt u wat u bij de gemeente kunt aanvragen.", path: ["main", "p.inleiding"], region: "main", textOverflow: "clip", textCut: { lost: true, linesCut: 1, linesHidden: 2, pixels: 40 } };

type Section = { examined: boolean; newlyClippedText: { where: string; alsoClippedAt200PercentZoom: unknown; textLost: boolean | null; pages: string }[]; textGone: { where: string }[]; controlsGone: { control: string }[]; byNeither: { where: string }[]; pagesWithHorizontalScroll: string[]; states: { state: string; newlyClippedText: { where: string }[]; textGone: { where: string }[] }[]; statesWithoutLoss: string[]; statesNotMeasured: string[]; notMeasured?: { page: string; reasonNl: string }[] };
const section = (run: RunData): Section => (zoom(run, "1.4.4") as { textScaling: Section }).textScaling;

test("the zoom dossier groups what only the larger text cuts off, says whether 200% zoom cuts it off too, and lists a state only for what is new", () => {
  const menuItem = { tag: "li", text: "Alles over ons", path: ["nav", "li"] };
  const run = {
    pages: [page("P1", scaled({ newlyClipped: [intro], controlsGone: ["a:Contact"] }), [intro]), page("P2", scaled({ newlyClipped: [intro], horizontalScroll: true })), page("P3", { failedNl: "alleen de tekst vergroten lukte niet: geen sessie" })],
    siteStates: {
      states: [
        { id: "component-menu", reached: true, files: { textScaling: "site-states/component-menu/textscaling.json", textScalingScreenshot: "site-states/component-menu/textscaling.png" } },
        { id: "component-dialoog", reached: true, files: { textScaling: "site-states/component-dialoog/textscaling.json" } },
        { id: "process-zoeken", reached: true, files: {} },
      ],
    },
    stateEvidence: {
      "component-menu": { textScaling: { ...scaled({ newlyClipped: [intro], textGone: [menuItem] }), viewport: { width: 1280, height: 800 }, stateStillReachedAfterwards: true } },
      "component-dialoog": { textScaling: scaled({ newlyClipped: [intro] }) },
    },
  } as unknown as RunData;
  const found = section(run);
  assert.equal(found.examined, true);
  assert.deepEqual(
    found.newlyClippedText.map((row) => [row.where, row.alsoClippedAt200PercentZoom, row.textLost, row.pages]),
    [["main >>> p.inleiding", "P1", true, "P1,P2"]],
    "one row for both pages; at 200% zoom only P1 cut it off too",
  );
  assert.deepEqual(found.controlsGone, [{ control: "a:Contact", pages: "P1" }]);
  assert.deepEqual(found.pagesWithHorizontalScroll, ["P2"]);
  assert.deepEqual(found.notMeasured, [{ page: "P3", reasonNl: "alleen de tekst vergroten lukte niet: geen sessie" }]);
  // The introduction the pages already show is not repeated for a state; what only the state shows is.
  assert.deepEqual(
    found.states.map((row) => [row.state, row.newlyClippedText.length, row.textGone.map((entry) => entry.where)]),
    [["component-menu", 0, ["nav >>> li"]]],
  );
  assert.deepEqual(found.statesWithoutLoss, ["component-dialoog"]);
  assert.deepEqual(found.statesNotMeasured, ["process-zoeken"]);
});

test("a run from before the sweep measured only the larger text says so in the dossier", () => {
  const run = { pages: [page("P1", undefined)], siteStates: null } as unknown as RunData;
  const found = section(run) as unknown as { examined: boolean; note: string };
  assert.equal(found.examined, false);
  assert.match(found.note, /loep zoom/);
});

test("a long list is cut at thirty rows and says how many more there are", () => {
  const many = Array.from({ length: 35 }, (_, index) => ({ tag: "li", text: `Punt ${index}`, path: ["nav", `li:nth-child(${index + 1})`] }));
  const found = section({ pages: [page("P1", scaled({ textGone: many }))] } as unknown as RunData) as unknown as { textGone: unknown[]; textGoneNotListed: number };
  assert.equal(found.textGone.length, 30);
  assert.equal(found.textGoneNotListed, 5);
});

test("1.4.4 names every field the dossier gives under zoom.textScaling", () => {
  const body = loadProcedure("1.4.4").body;
  const run = { pages: [page("P1", scaled({ newlyClipped: [intro] }))] } as unknown as RunData;
  const there = JSON.stringify(section(run));
  for (const field of ["newlyClippedText", "alsoClippedAt200PercentZoom", "textGone", "controlsGone", "byNeither", "onlyByTextOnly", "statesWithoutLoss", "notMeasured"]) {
    assert.ok(body.includes(`\`${field}\``), `1.4.4 does not name \`${field}\``);
    if (field !== "notMeasured") assert.ok(there.includes(`"${field}"`), `the dossier has no ${field}`);
  }
  assert.ok(body.includes("`zoom.textScaling`"));
});
