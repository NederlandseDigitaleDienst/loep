import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import { VIEWPORT_PROBES } from "../src/instruments/overflow.ts";
import { textScaling, textSizes, zoomOnly, type TextScaling, type TextSize } from "../src/instruments/textsize.ts";
import { sweepCoverageGaps } from "../src/lib/sweep-coverage.ts";
import { coveredPage, coveredRun } from "./fixtures/covered-run.ts";
import { pageCoverage, stateCoverage, zoom } from "../src/lib/extractors.ts";
import { loadProcedure } from "../src/lib/procedures.ts";
import { placesToMeasure } from "../src/lib/verdict.ts";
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
  assert.equal(scaling.comparedWithZoom, scaling.blocks, "every piece of text is laid next to its size at 200% zoom");
});

test("1.4.4-inleiding: Berkenveen, whose introduction grows with its text, gives no row", async () => {
  const { scaling, atIntro } = await sweepTextScaling(`${fixture.origins.clean}/producten.html`);
  assert.deepEqual(scaling.textOnly.newlyClipped.filter(atIntro), []);
  assert.deepEqual(scaling.textOnly.textGone.filter(atIntro), []);
  assert.deepEqual(scaling.textOnly.newlyClipped, [], "nothing else on the page is cut off by the larger text either");
});

type Zoomed = { clipped?: { path: string[] }[]; visibleControls?: string[]; content?: { headings: string[]; textBlocks: string[] }; targets?: { tag: string; text: string }[] };
const page = (label: string, scaling: PageData["textScaling"], zoomed: Zoomed = {}): PageData =>
  ({
    label,
    dir: `pages/${label}`,
    item: { url: `https://example.org/${label}`, templateHash: label, kind: "page" },
    facts: { counts: { elements: 10 } },
    targets: zoomed.targets ?? [],
    zoom200: { visibleControls: zoomed.visibleControls ?? [], horizontalScroll: false, offenders: [], clipped: zoomed.clipped ?? [], ...(zoomed.content ? { content: zoomed.content } : {}) },
    textScaling: scaling,
  }) as unknown as PageData;

const scaled = (parts: Partial<TextScaling["textOnly"]> = {}, rest: Partial<TextScaling> = {}): TextScaling => ({
  note: "",
  blocks: 10,
  comparedWithZoom: 10,
  doubledByZoom: 10,
  doubledByTextOnly: 9,
  onlyByTextOnly: [],
  byNeither: [],
  ...rest,
  textOnly: { newlyClipped: [], textGone: [], controlsGone: [], horizontalScroll: false, ...parts },
});

const intro = { tag: "p", text: "Hier vindt u wat u bij de gemeente kunt aanvragen.", path: ["main", "p.inleiding"], region: "main", textOverflow: "clip", textCut: { lost: true, linesCut: 1, linesHidden: 2, pixels: 40 } };

type Row = { where: string; region: string | null; alsoClippedAt200PercentZoom: unknown; alsoNotVisibleAt200PercentZoom: unknown; textLost: boolean | null; pages: string; control: string; rows?: number; examples: string[] };
type Section = {
  examined: boolean;
  newlyClippedText: Row[];
  textGone: Row[];
  controlsGone: Row[];
  byNeither: Row[];
  pagesWithHorizontalScroll: string[];
  notComparedWithZoom: string[];
  states: { state: string; newlyClippedText: Row[]; textGone: Row[]; controlsGone: string[]; notComparedWithZoom: boolean }[];
  statesWithoutLoss: string[];
  statesNotMeasured: { state: string; reasonNl: string }[];
  statesWithoutMeasurement: string[];
  notMeasured?: { page: string; reasonNl: string }[];
};
const section = (run: RunData): Section => (zoom(run, "1.4.4") as { textScaling: Section }).textScaling;

test("the zoom dossier groups what only the larger text cuts off, says whether 200% zoom cuts it off too, and lists a state only for what is new", () => {
  const menuItem = { tag: "li", text: "Alles over ons", path: ["nav", "li"], region: "navigation" };
  const run = {
    pages: [
      page("P1", scaled({ newlyClipped: [intro], controlsGone: ["a|Contact|navigation"], horizontalScroll: true }), { clipped: [intro] }),
      page("P2", scaled({ newlyClipped: [intro] })),
      page("P3", { failedNl: "alleen de tekst vergroten lukte niet: geen sessie" }),
    ],
    siteStates: {
      states: [
        { id: "component-menu", reached: true, files: { textScaling: "site-states/component-menu/textscaling.json", textScalingScreenshot: "site-states/component-menu/textscaling.png" } },
        { id: "component-dialoog", reached: true, files: { textScaling: "site-states/component-dialoog/textscaling.json" } },
        { id: "component-zijmenu", reached: true, files: { textScaling: "site-states/component-zijmenu/textscaling.json" } },
        { id: "process-zoeken", reached: true, files: {} },
      ],
    },
    stateEvidence: {
      "component-menu": { textScaling: { ...scaled({ newlyClipped: [intro], textGone: [menuItem], controlsGone: ["a|Contact|navigation", "button|Sluiten|null"] }), viewport: { width: 1280, height: 800 }, stateStillReachedAfterwards: true } },
      // Sideways scrolling that a page already shows says nothing new in a state.
      "component-dialoog": { textScaling: scaled({ newlyClipped: [intro], horizontalScroll: true }) },
      "component-zijmenu": { textScaling: { failedNl: "alleen de tekst vergroten lukte niet: frame weg" } },
    },
  } as unknown as RunData;
  const found = section(run);
  assert.equal(found.examined, true);
  assert.deepEqual(
    found.newlyClippedText.map((row) => [row.where, row.alsoClippedAt200PercentZoom, row.textLost, row.pages]),
    [["main >>> p.inleiding", "P1", true, "P1,P2"]],
    "one row for both pages; at 200% zoom only P1 cut it off too",
  );
  assert.deepEqual(found.controlsGone.map((row) => [row.control, row.region, row.pages]), [["a|Contact|navigation", "navigation", "P1"]]);
  assert.deepEqual(found.pagesWithHorizontalScroll, ["P1"]);
  assert.deepEqual(found.notMeasured, [{ page: "P3", reasonNl: "alleen de tekst vergroten lukte niet: geen sessie" }]);
  // The introduction and the control the pages already show are not repeated for a state; what only the state shows is.
  assert.deepEqual(
    found.states.map((row) => [row.state, row.newlyClippedText.length, row.textGone.map((entry) => entry.where), row.controlsGone]),
    [["component-menu", 0, ["nav >>> li"], ["button|Sluiten|null"]]],
  );
  assert.deepEqual(found.statesWithoutLoss, ["component-dialoog"]);
  assert.deepEqual(found.statesNotMeasured, [{ state: "component-zijmenu", reasonNl: "alleen de tekst vergroten lukte niet: frame weg" }]);
  // A state the sweep never measured this way is a gap of the sweep, apart from one where the measurement failed.
  assert.deepEqual(found.statesWithoutMeasurement, ["process-zoeken"]);
});

test("a run whose sweep did not measure only the text larger is a gap of the sweep at the gate, per page and per state", () => {
  const older = coveredPage("P1", "https://site.nl/", { textScaling: undefined });
  const gaps = sweepCoverageGaps(coveredRun([older, coveredPage("P2", "https://site.nl/b")])).coverage;
  assert.deepEqual(gaps.map((gap) => [gap.page, gap.measured]), [["P1", { missing: ["textOnlyLarger"] }]]);
  assert.match(gaps[0]!.missingNl, /Draai collect opnieuw/);
  // A state without the file is owed by the sweep too.
  assert.equal(stateCoverage({ id: "component-menu", kind: "component", reached: true, files: {} } as never, coveredRun([older])).textOnlyLarger, false);
});

test("loep zoom keeps its measurement at 200% zoom where only the text larger fails, and says which text zoom does not double", () => {
  const before = [
    { tag: "h1", text: "Producten", path: ["h1"], drawn: 32 },
    { tag: "p", text: "Inleiding", path: ["p"], drawn: 16 },
    { tag: "p", text: "Dia", path: ["p.dia"], drawn: 20 },
  ];
  const atZoom = [
    { tag: "h1", text: "Producten", path: ["h1"], drawn: 32 },
    { tag: "p", text: "Inleiding", path: ["p"], drawn: 16 },
    { tag: "p", text: "Dia", path: ["p.dia"], drawn: 10 },
  ];
  const only = zoomOnly(before, atZoom, "alleen de tekst vergroten lukte niet: geen sessie");
  assert.deepEqual([only.failedNl, only.blocks, only.comparedWithZoom, only.doubledByZoom], ["alleen de tekst vergroten lukte niet: geen sessie", 3, 3, 2]);
  assert.deepEqual(only.notDoubledByZoom.map((entry) => [entry.text, entry.byZoom]), [["Dia", 1]], "text sized to the window does not grow with zoom");
});

test("a page or state where only the larger text failed counts as measured, so the gate does not send the sweep back for it", () => {
  const failedPage = page("P1", { failedNl: "alleen de tekst vergroten lukte niet: weigert" });
  const run = { pages: [failedPage], siteStates: { states: [] } } as unknown as RunData;
  assert.equal(pageCoverage(failedPage, run).textOnlyLarger, true);
  assert.equal(pageCoverage(page("P2", undefined), run).textOnlyLarger, false, "a page without the file is a gap");
  const state = { id: "component-menu", kind: "component", reached: true, files: { textScaling: "site-states/component-menu/textscaling.json" } };
  assert.equal(stateCoverage(state as never, { ...run, stateEvidence: { "component-menu": { textScaling: { failedNl: "weg" } } } } as unknown as RunData).textOnlyLarger, true);
});

test("lost text comes first and the main content before the navigation; a region with many rows becomes one row", () => {
  const header = { tag: "span", text: "Zoeken", path: ["header", "span"], region: "banner", textCut: { lost: false, linesCut: 0, linesHidden: 0, pixels: 2 } };
  const aside = { tag: "p", text: "Let op", path: ["aside", "p"], region: "complementary", textCut: { lost: true, linesCut: 1, linesHidden: 0, pixels: 10 } };
  const menu = Array.from({ length: 5 }, (_, index) => ({ tag: "li", text: `Punt ${index}`, path: ["nav", `li:nth-child(${index + 1})`], region: "navigation" }));
  const body = { tag: "p", text: "Inleiding", path: ["main", "p"], region: "main" };
  const found = section({ pages: [page("P1", scaled({ newlyClipped: [header, aside, intro], textGone: [...menu, body] }), { content: { headings: [], textBlocks: ["Punt 0", "Punt 1", "Punt 2", "Punt 3", "Punt 4"] } })] } as unknown as RunData);
  assert.deepEqual(found.newlyClippedText.map((row) => row.where), ["main >>> p.inleiding", "aside >>> p", "header >>> span"]);
  assert.deepEqual(
    found.textGone.map((row) => [row.region, row.rows ?? 1, row.alsoNotVisibleAt200PercentZoom]),
    [["main", 1, true], ["navigation", 5, false]],
    "the menu is one row, and at 200% zoom its items are visible: no loss for R5",
  );
  assert.deepEqual(found.textGone[1]!.examples, ["Punt 0", "Punt 1", "Punt 2"]);
});

test("around the main content only rows that 200% zoom shows are folded; what zoom does not show either, and the main content, stay row by row", () => {
  const menu = Array.from({ length: 5 }, (_, index) => ({ tag: "li", text: `Punt ${index}`, path: ["nav", `li:nth-child(${index + 1})`], region: "navigation" }));
  const body = Array.from({ length: 5 }, (_, index) => ({ tag: "p", text: `Alinea ${index}`, path: ["main", `p:nth-child(${index + 1})`], region: "main (Inhoud)" }));
  const found = section({ pages: [page("P1", scaled({ textGone: [...menu, ...body] }), { content: { headings: [], textBlocks: ["Punt 0", "Punt 1"] } })] } as unknown as RunData) as Section & { textGoneNotListed?: number };
  assert.deepEqual(
    found.textGone.map((row) => [row.region, row.rows ?? 1, row.alsoNotVisibleAt200PercentZoom]),
    [...body.map(() => ["main (Inhoud)", 1, true]), ["navigation", 1, true], ["navigation", 1, true], ["navigation", 1, true], ["navigation", 1, false], ["navigation", 1, false]],
    "a landmark named main comes first; around it what zoom does not show either comes before the rest, and two menu items zoom shows are too few to fold",
  );
  assert.equal(found.textGoneNotListed, undefined);
  const folded = section({ pages: [page("P1", scaled({ textGone: menu }), { content: { headings: [], textBlocks: menu.map((item) => item.text) } })] } as unknown as RunData) as Section & { textGoneNotListed?: number };
  assert.deepEqual(folded.textGone.map((row) => row.rows), [5]);
  assert.equal(folded.textGoneNotListed, 2, "the rows that only stand in the count are not listed");
});

test("text cut off only with the larger text is not called shown in full at 200% zoom when zoom does not show it as a heading or block", () => {
  const shown = { tag: "p", text: "Openingstijden", path: ["main", "p.tijden"], region: "main" };
  const other = { tag: "div", text: "Een blok met meer tekst", path: ["main", "div.blok"], region: "main" };
  const found = section({ pages: [page("P1", scaled({ newlyClipped: [shown, other] }), { content: { headings: [], textBlocks: ["Openingstijden"] } }), page("P2", scaled({ newlyClipped: [shown] }))] } as unknown as RunData);
  assert.deepEqual(
    found.newlyClippedText.map((row) => [row.where, row.alsoClippedAt200PercentZoom]),
    [["main >>> div.blok", null], ["main >>> p.tijden", null]],
    "shown at zoom on P1 but unknown on P2 is no answer for both; a block zoom does not list is unknown",
  );
  const onlyShown = section({ pages: [page("P1", scaled({ newlyClipped: [shown] }), { content: { headings: [], textBlocks: ["Openingstijden"] } })] } as unknown as RunData);
  assert.equal(onlyShown.newlyClippedText[0]!.alsoClippedAt200PercentZoom, false);
});

test("a control that stands twice is gone at 200% zoom when fewer copies show there, and a bar in its text does not break the region", () => {
  const targets = [{ tag: "a", text: "Lees meer" }, { tag: "a", text: "Lees meer" }, { tag: "button", text: "Ja | Nee" }];
  const found = section({ pages: [page("P1", scaled({ controlsGone: ["a|Lees meer|main", "button|Ja | Nee|navigation"] }), { targets, visibleControls: ["a:Lees meer", "button:Ja | Nee"] })] } as unknown as RunData);
  assert.deepEqual(found.controlsGone.map((row) => [row.control, row.region, row.alsoNotVisibleAt200PercentZoom]), [["a|Lees meer|main", "main", true], ["button|Ja | Nee|navigation", "navigation", false]]);
});

test("a control gone with the larger text says whether 200% zoom shows it, from the controls of the zoom probe", () => {
  const targets = [{ tag: "a", text: "Contact" }, { tag: "a", text: "Over ons" }];
  const found = section({ pages: [page("P1", scaled({ controlsGone: ["a|Contact|navigation", "a|Over ons|navigation"] }), { targets, visibleControls: ["a:Contact"] })] } as unknown as RunData);
  assert.deepEqual(found.controlsGone.map((row) => [row.control, row.alsoNotVisibleAt200PercentZoom]), [["a|Over ons|navigation", true], ["a|Contact|navigation", false]], "what zoom does not show either comes first");
});

test("a page or state whose text was not laid next to 200% zoom says so", () => {
  const run = {
    pages: [page("P1", scaled({}, { comparedWithZoom: 0 })), page("P2", scaled({}, { blocks: 0, comparedWithZoom: 0 }))],
    siteStates: { states: [{ id: "component-menu", reached: true, files: { textScaling: "x.json" } }] },
    stateEvidence: { "component-menu": { textScaling: scaled({}, { comparedWithZoom: 0 }) } },
  } as unknown as RunData;
  const found = section(run);
  assert.deepEqual(found.notComparedWithZoom, ["P1"], "a page without text has nothing to compare");
  assert.deepEqual(found.states.map((row) => [row.state, row.notComparedWithZoom]), [["component-menu", true]]);
});

test("a narrow state has no 200% zoom of its own by design: not compared with zoom is no gap there, and no place for the judge (#853, #858)", () => {
  const cut = { tag: "a", text: "Afspraak maken", path: ["#menu", "a.afspraak"], region: "navigation" };
  const narrow = { ...scaled({}, { comparedWithZoom: 0 }), viewport: { width: 360, height: 740 } };
  const narrowWithLoss = { ...scaled({ newlyClipped: [cut] }, { comparedWithZoom: 0 }), viewport: { width: 360, height: 740 } };
  const wide = { ...scaled({}, { comparedWithZoom: 0 }), viewport: { width: 1280, height: 800 } };
  const state = (id: string, width: number) => ({ id, reached: true, viewport: { width, height: 740 }, files: { textScaling: `${id}.json` } });
  const run = {
    pages: [page("P1", scaled({}))],
    siteStates: { states: [state("component-menu-smal", 360), state("component-knop-smal", 360), state("component-zoek", 1280)] },
    stateEvidence: { "component-menu-smal": { textScaling: narrow }, "component-knop-smal": { textScaling: narrowWithLoss }, "component-zoek": { textScaling: wide } },
  } as unknown as RunData;
  const found = section(run) as unknown as { states: { state: string; notComparedWithZoom: boolean; zoomNotApplicableNl?: string }[]; statesWithoutLoss: string[] };
  // Without a loss the narrow state is one without loss; with one it is listed, as compared with the reflow at 320 pixels.
  assert.deepEqual(found.statesWithoutLoss, ["component-menu-smal"]);
  assert.deepEqual(found.states.map((row) => [row.state, row.notComparedWithZoom]), [["component-knop-smal", false], ["component-zoek", true]]);
  assert.match(found.states[0]!.zoomNotApplicableNl!, /^niet van toepassing op smal scherm: het venster is 360 pixels breed/);
  assert.equal(found.states[1]!.zoomNotApplicableNl, undefined);
  const places = placesToMeasure({ zoom: { textScaling: found } }, "1.4.4");
  assert.deepEqual(places.map((place) => place.place), ["component-zoek"]);
});

test("a run from before the sweep measured only the larger text says so in the dossier", () => {
  const run = { pages: [page("P1", undefined)], siteStates: null } as unknown as RunData;
  const found = section(run) as unknown as { examined: boolean; note: string };
  assert.equal(found.examined, false);
  assert.match(found.note, /loep zoom/);
});

test("a long list is cut at thirty rows and says how many more there are", () => {
  const many = Array.from({ length: 35 }, (_, index) => ({ tag: "p", text: `Alinea ${index}`, path: ["main", `p:nth-child(${index + 1})`], region: `region-${index}` }));
  const found = section({ pages: [page("P1", scaled({ textGone: many }))] } as unknown as RunData) as unknown as { textGone: unknown[]; textGoneNotListed: number };
  assert.equal(found.textGone.length, 30);
  assert.equal(found.textGoneNotListed, 5);
});

test("1.4.4 names every field the dossier gives under zoom.textScaling", () => {
  const body = loadProcedure("1.4.4").body;
  const run = { pages: [page("P1", scaled({ newlyClipped: [intro], textGone: [intro] }))], siteStates: { states: [{ id: "x", reached: true, files: {} }] } } as unknown as RunData;
  const there = JSON.stringify(section(run));
  const named = ["newlyClippedText", "alsoClippedAt200PercentZoom", "alsoNotVisibleAt200PercentZoom", "textGone", "controlsGone", "byNeither", "onlyByTextOnly", "notComparedWithZoom", "statesWithoutLoss", "statesNotMeasured", "statesWithoutMeasurement", "notMeasured", "newlyClippedTextNotListed", "notDoubledByZoom"];
  for (const field of named) assert.ok(body.includes(`\`${field}\``), `1.4.4 does not name ${field}`);
  for (const field of named.filter((name) => !["notMeasured", "newlyClippedTextNotListed", "notDoubledByZoom"].includes(name))) assert.ok(there.includes(`"${field}"`), `the dossier has no ${field}`);
  assert.ok(body.includes("`zoom.textScaling`"));
});
