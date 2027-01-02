import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright";
import type { ComposedSite } from "../fixtures/composed/key.ts";
import { startComposedSites, type ComposedServer } from "../fixtures/composed/serve.ts";
import { call } from "../src/browser/call.ts";
import { INPAGE_PATH, launchBrowser, loadPage, newContext } from "../src/browser/session.ts";
import type { Described } from "../src/instruments/activate.ts";
import { probeTrigger } from "../src/instruments/dialog.ts";
import { collectFacts } from "../src/instruments/facts.ts";
import type { DialogState, Facts, RunData } from "../src/lib/rundata.ts";
import { series } from "../src/lib/extractors.ts";
import type { SeriesRow } from "../src/lib/series.ts";
import { sweepCandidates } from "../src/lib/sweep-candidates.ts";
import { measured } from "./measured.ts";
import { tempDir } from "./temp-dir.ts";

// Composed parts of 4.1.2 (fixtures/composed): a button that changes its name, a card that turns over, a carousel as a whole.

let sites: ComposedServer;
let browser: Browser;
let scratch: string;

before(async () => {
  scratch = tempDir("loep-composed-");
  sites = await startComposedSites({ elzenrade: 0, wilgenhoek: 0 });
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  await sites?.close();
  rmSync(scratch, { recursive: true, force: true });
});

async function open(site: ComposedSite, path: string): Promise<Page> {
  const context = await newContext(browser, { viewport: { width: 1280, height: 800 } });
  await context.addInitScript({ path: INPAGE_PATH });
  const page = await context.newPage();
  await loadPage(page, `${sites.origins[site]}${path}`);
  return page;
}

async function press(site: ComposedSite, path: string, name: string): Promise<DialogState> {
  const page = await open(site, path);
  try {
    const trigger = (await call<Described[]>(page, "triggers")).find((found) => found.text === name);
    assert.ok(trigger, `no button ${name}`);
    return (await probeTrigger(page, trigger, { label: "P01", url: page.url(), outDir: scratch, viewport: "1280x800", socketMessagesBlocked: () => 0, seenSettings: new Set() })).dialog;
  } finally {
    await page.context().close();
  }
}

async function factsOf(site: ComposedSite, path: string): Promise<Facts> {
  const page = await open(site, path);
  try {
    return (await collectFacts(page)) as unknown as Facts;
  } finally {
    await page.context().close();
  }
}

const runWith = (dialogs: DialogState[], facts: Partial<Facts> = {}): RunData => ({ pages: [{ label: "P01", item: { url: "https://voorbeeld.nl/" }, facts: { controls: [], links: [], landmarks: [], ...facts } }], states: { dialogs } }) as unknown as RunData;
const candidates = (dialog: DialogState): string[] => sweepCandidates(runWith([dialog])).filter((found) => found.criterion === "4.1.2").map((found) => found.noteNl ?? "");

test("a button that opens a panel and then itself is called Sluiten is one button with two names, and a candidate", async () => {
  const dialog = await press("wilgenhoek", "/", "Filters");
  assert.equal(dialog.kind, "uitklapper");
  assert.deepEqual(dialog.triggerChange, { nameBefore: "Filters", nameAfter: "Sluiten", element: "zelfde" });
  const [note, ...rest] = candidates(dialog);
  assert.equal(rest.length, 0);
  assert.match(note!, /één knop die eerst "Filters" heet en daarna "Sluiten": er is dus geen aparte sluitknop/);
});

test("names that each tell the state are in the row, for the judge to weigh", async () => {
  const dialog = await press("elzenrade", "/", "Filters openen");
  assert.deepEqual(dialog.triggerChange, { nameBefore: "Filters openen", nameAfter: "Filters sluiten", element: "zelfde" });
});

test("a button that the page draws again on opening is pressed on as the same button", async () => {
  const dialog = await press("wilgenhoek", "/", "Buurten");
  assert.equal(dialog.kind, "uitklapper");
  assert.equal(measured(dialog.appeared)?.closesAgain, true);
  assert.deepEqual(dialog.triggerChange, { nameBefore: "Buurten", nameAfter: "Sluiten", element: "ander op dezelfde plek" });
  assert.equal(candidates(dialog).length, 1);
  // Told with aria-expanded: nothing to ask.
  assert.deepEqual(candidates(await press("elzenrade", "/", "Buurten")), []);
});

test("a button whose panel has a close button of its own is no candidate", async () => {
  const dialog = await press("wilgenhoek", "/", "Hulp bij zoeken");
  assert.notEqual(dialog.kind, "uitklapper");
  assert.deepEqual(candidates(dialog), []);
});

test("a card that turns over and an answer without height are reactions, though the text of the page stays the same", async () => {
  const [card, inComponent] = (await Promise.all(["Draai de kaart", "Wat is pmd?"].map((name) => press("wilgenhoek", "/afval", name)))) as [DialogState, DialogState];
  assert.equal(card.activatedBy, "Enter");
  assert.equal(card.kind, "uitklapper");
  assert.deepEqual(measured(card.appeared)?.texts.map((text) => [text.text, text.via, text.hiddenBefore]), [["Wij halen restafval om de week op dinsdag op.", "drawn", "omgedraaid"]]);
  assert.match(candidates(card)[0] ?? "", /stond al in de pagina, maar was niet te zien \(omgedraaid\)/);
  assert.equal(inComponent.kind, "uitklapper");
  assert.equal(measured(inComponent.appeared)?.texts[0]?.hiddenBefore, "afgekapt");
  assert.equal(candidates(inComponent).length, 1);
  // It was there for assistive technology all along: no message that nobody tells (4.1.3).
  assert.deepEqual(sweepCandidates(runWith([card, inComponent])).filter((found) => found.criterion === "4.1.3"), []);
  for (const told of await Promise.all(["Draai de kaart", "Wat is pmd?"].map((name) => press("elzenrade", "/afval", name)))) {
    assert.equal(told.kind, "uitklapper");
    assert.equal(told.stateChanged, true);
    assert.deepEqual(candidates(told), []);
  }
});

test("going on in a series is no expander, also with two parts, and a third press is no proof", async () => {
  for (const dialog of await Promise.all(["Volgende wijk", "Vorige wijk"].map((name) => press("elzenrade", "/nieuws", name)))) {
    assert.equal(measured(dialog.appeared)?.closesAgain, false, dialog.trigger);
    assert.deepEqual(candidates(dialog), []);
  }
});

test("a carousel stands in the dossier with all its parts, and what is missing on each", async () => {
  const rowsOf = async (site: ComposedSite): Promise<SeriesRow[]> => (series(runWith([], await factsOf(site, "/nieuws")), "4.1.2") as { rows: SeriesRow[] }).rows;
  const [wrong, right] = await Promise.all([rowsOf("wilgenhoek"), rowsOf("elzenrade")]);
  for (const rows of [wrong, right]) {
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((row) => [row.cardCount, row.previous.length, row.next.length, row.dots.length]), [[3, 1, 1, 3], [2, 1, 1, 0]]);
  }
  assert.deepEqual(wrong[0]!.lookAt, ['een omhulsel met role="region" zonder naam: de browser geeft die rol dan niet door', "1 knop(pen) voor vorige of volgende zonder naam", "geen stip meldt welk deel in beeld is", "1 bedieningselement(en) in de kaarten zonder naam"]);
  assert.deepEqual(right.flatMap((row) => row.lookAt), []);
  assert.deepEqual(wrong[1]!.lookAt, []);
  assert.ok(right[0]!.wrappers.includes('<div role="region"> region "Uitgelicht nieuws"'), JSON.stringify(right[0]!.wrappers));
  assert.match(wrong[0]!.cards[0]!, /^in beeld: .*erin: <a> link "Lees meer over nieuwe brug"; <button> button zonder naam$/);
  assert.match(wrong[0]!.cards[1]!, /^buiten beeld: /);
});

test("every build of a series is one candidate that asks for all its parts; a pager of links is none", async () => {
  const facts = await factsOf("wilgenhoek", "/nieuws");
  const run = runWith([], facts);
  run.pages.push({ ...run.pages[0]!, label: "P02" });
  const found = sweepCandidates(run).filter((candidate) => candidate.id.startsWith("S-W"));
  assert.deepEqual(found.map((candidate) => [candidate.id, candidate.criterion, candidate.places?.length]), [["S-W01", "4.1.2", 2], ["S-W02", "4.1.2", 2]]);
  assert.match(found[0]!.noteNl ?? "", /omhulsel, vorige en volgende, stippen, kaarten/);
  assert.deepEqual((await factsOf("wilgenhoek", "/afval")).series, []);
});
