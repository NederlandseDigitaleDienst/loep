import assert from "node:assert/strict";
import { test } from "node:test";
import { documents } from "../src/lib/document-evidence.ts";
import { bypass, headings, keyboard, links, siteStates, tables } from "../src/lib/extractors.ts";
import type { PageData, RunData } from "../src/lib/rundata.ts";

// What the dossier says with the facts of dossier-facts.test.ts: the rows a judge reads. An older run, without the fact, gives no claim.

const box = { x: 0, y: 0, width: 100, height: 20 };
const element = (tag: string, path: string, role: string, name: string, extra: Record<string, unknown> = {}) => ({ tag, path: [path], box, visible: true, text: name, region: "main", roleAttr: null, ariaLabel: null, ariaHidden: false, lang: null, ax: { role, name, description: null, ignored: false, properties: { focusable: true } }, ...extra });
const link = (path: string, text: string, href: string, extra: Record<string, unknown> = {}) => element("a", path, "link", text, { href, target: null, context: "", sentence: null, sentenceFrom: null, ...extra });
const control = (path: string, role: string, name: string, extra: Record<string, unknown> = {}) => element("button", path, role, name, { type: "button", autocomplete: null, required: false, placeholder: null, disabled: false, labelText: null, inForm: false, tabindex: null, ...extra });
const facts = (extra: Record<string, unknown> = {}) => ({ url: "", title: "", lang: "nl", headings: [], landmarks: [], images: [], backgroundImages: [], links: [], controls: [], langParts: [], iframes: [], tables: [], counts: {}, listeners: {}, timers: { intervals: [], longTimeouts: [] }, mainText: "", ...extra });
const walk = (extra: Record<string, unknown> = {}) => ({ outcome: "completed", stopCount: 0, stops: [], ...extra });

function runOf(pageFacts: Record<string, unknown>, rest: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): RunData {
  const page = { label: "P1", item: { url: "https://site.nl/", kind: "structured", status: 200, slug: "P1", templateHash: "P1", reason: "" }, dir: "pages/P1", facts: facts(pageFacts), tabwalk: walk(), scrollRegions: [], ...rest } as unknown as PageData;
  return { pages: [page], states: null, contrast: null, dir: "", inventory: { totals: {}, pages: [] }, sample: { items: [] }, siteModel: null, siteStates: null, stateEvidence: {}, ...extra } as unknown as RunData;
}
const modelled = (closings?: unknown[]) => runOf({}, {}, {
  siteModel: { blockers: [{ id: "cookies", kind: "cookie-banner", descriptionNl: "Melding", recipe: "r" }], pageTypes: [], components: [{ id: "filter", descriptionNl: "Filter", recipe: "f" }], processes: [], frames: [], notesNl: [] },
  siteStates: {
    siteSha256: "", seeded: { blockers: ["cookies"], cookies: 0, storedValues: 0 }, dismissals: [], ...(closings ? { closings } : {}),
    states: [{ id: "component-filter", kind: "component", modelId: "filter", url: "https://site.nl/", viewport: { width: 1280, height: 800 }, reached: true, files: {}, pageTypes: [], textOnOpening: { appeared: ["3 routes gevonden"], more: 0, focus: null } }],
  },
  stateEvidence: { "component-filter": { facts: facts(), tabwalk: walk(), engines: { results: [] }, contrast: { measurements: [], controls: [], graphics: [] } } },
});
const json = (value: unknown): string => JSON.stringify(value);

test("a link in a nested list comes with the item above that list", () => {
  const twice = (parentItem?: string) => [link("#a", "Lees meer", "https://site.nl/hond", parentItem ? { parentItem } : {}), link("#b", "Lees meer", "https://site.nl/fiets")];
  assert.match(json(links(runOf({ links: twice("Mag mijn hond mee?") }), "2.4.4")), /"parentItem":"Mag mijn hond mee\?"/);
  assert.doesNotMatch(json((links(runOf({ links: twice() }), "2.4.4") as { flagged?: unknown }).flagged), /parentItem/);
});

test("a picture that a page links to comes with the caption of its figure, and another file does not", () => {
  const picture = (url: string) => ({ item: { url, linkedFrom: [{ page: "https://site.nl/", text: "Bekijk" }] }, facts: { status: "read", kind: "image", images: [], pages: 1, files: {}, notMeasuredNl: [] } });
  const run = runOf({ links: [link("#a", "Bekijk", "https://site.nl/een.png", { figureCaption: "Het plateau is vierkant." })] }, {}, { documents: [picture("https://site.nl/een.png"), picture("https://site.nl/twee.png")] });
  const rows = (documents(run, "1.1.1") as { documents: { figureCaptions?: string[] }[] }).documents;
  assert.deepEqual(rows.map((row) => row.figureCaptions), [["Het plateau is vierkant."], undefined]);
  // Also when the link only shows in an opened part of the page.
  const inState = runOf({}, {}, { documents: [picture("https://site.nl/een.png")], stateEvidence: { "component-faq": { facts: facts({ links: [link("#a", "Bekijk", "https://site.nl/een.png", { figureCaption: "Het plateau is rond." })] }) } } });
  assert.deepEqual((documents(inState, "1.1.1") as { documents: { figureCaptions?: string[] }[] }).documents[0]!.figureCaptions, ["Het plateau is rond."]);
});

test("a table comes with its columns, and a block styled as a heading is a candidate with its own words", () => {
  const table = { path: ["#t"], visible: true, text: "", caption: "", headerCells: 0, rows: 3, columns: 4 };
  const rowsOf = (run: RunData) => (tables(run, "1.3.1") as { tables: { columns?: number }[] }).tables;
  assert.equal(rowsOf(runOf({ tables: [table] }))[0]!.columns, 4);
  assert.equal("columns" in rowsOf(runOf({ tables: [{ ...table, columns: undefined }] }))[0]!, false);
  const structure = { beforeHeading: [], cardTitlesAtSectionLevel: [], headingsWithoutContent: [], dashLines: [], boldLeads: [{ tag: "div", path: ["#w"], region: "main", text: "Extra wensen", kind: "styled-block", followedBy: "Kies hier" }] };
  assert.match(json((headings(runOf({ structure }), "1.3.1") as { candidates: unknown }).candidates), /"boldText":"Extra wensen","kind":"los blok, vetter of groter dan de tekst eronder"/);
});

test("a tab outside the Tab order that no arrow key reaches is a candidate for 2.1.1 alone, and one that is reached is none", () => {
  const tabs = { controls: [control("#een", "tab", "Zomer", { tabindex: "0" }), control("#twee", "tab", "Winter", { tabindex: "-1" }), control("#menu", "button", "Los", { tabindex: "-1" })] };
  const stop = { path: ["#een"], tag: "button", text: "Zomer", region: "main", visible: true, inViewport: true, coveredBy: null, focusPixelShare: 0.1 };
  const found = (criterion: string, arrowReach: unknown) => (keyboard(runOf(tabs, { tabwalk: walk({ stopCount: 1, stops: [stop], arrowReach }) }), criterion) as { widgetItemsNotReached?: { name: string }[] }).widgetItemsNotReached;
  assert.deepEqual(found("2.1.1", [])!.map((row) => row.name), ["Winter"]);
  assert.deepEqual(found("2.1.1", [{ from: "#een", key: "ArrowRight", reached: [{ where: "#twee", tag: "button", text: "Winter" }] }]), []);
  assert.deepEqual(found("2.1.1", undefined), [], "arrow keys that were not tried prove nothing; arrowKeysExamined says so");
  assert.equal(found("2.4.7", []), undefined);
});

test("what lay over a link on the way back is a row of 2.4.11, and a page without that walk is named", () => {
  const back = { outcome: "completed", stops: [{ tag: "a", text: "Link 3", region: "main", where: "#l3", coveredBy: "header", screenshot: "probes/focus/terug-1.png" }, { tag: "a", text: "Link 2", region: "main", where: "#l2", coveredBy: null, screenshot: null }] };
  const of = (tabwalk: Record<string, unknown>) => (keyboard(runOf({}, { tabwalk }), "2.4.11") as { walkedBack: { examined: boolean; pagesNotWalkedBack?: string[]; covered: { name: string; screenshot: string }[] } }).walkedBack;
  assert.deepEqual(of(walk({ back })).covered.map((row) => [row.name, row.screenshot]), [["Link 3", "pages/P1/probes/focus/terug-1.png"]]);
  assert.equal(of(walk({ back })).examined, true);
  assert.deepEqual([of(walk()).examined, of(walk()).pagesNotWalkedBack], [false, ["P1"]]);
});

test("a second skip link comes with what it points to, and so does the first when it was not activated", () => {
  const anchor = (text: string, target: unknown) => ({ text, aim: { href: "#x", target, following: null } });
  const anchors = [anchor("Naar de inhoud", { tag: "main", id: "inhoud", path: ["#inhoud"], rendered: true, tabindex: null }), anchor("Naar zoeken", { missing: "zoeken" })];
  const others = (isSkipLink: boolean, leadingAnchors?: unknown[]) => (bypass(runOf({}, { skiplink: { firstTabStop: { tag: "a", text: "Naar de inhoud", region: null }, isSkipLink, ...(leadingAnchors ? { leadingAnchors } : {}) } }), "2.4.1") as { pages: { otherLeadingAnchors?: { link: string; target: string }[] }[] }).pages[0]!.otherLeadingAnchors;
  assert.deepEqual(others(true, anchors)!.map((row) => row.link), ["Naar zoeken"]);
  assert.match(others(true, anchors)![0]!.target, /geen element/);
  assert.deepEqual(others(false, anchors)!.map((row) => row.link), ["Naar de inhoud", "Naar zoeken"]);
  assert.equal(others(true, anchors.slice(0, 1)), undefined);
  assert.equal(others(true), undefined);
});

test("a closed notice tells 2.4.3 where the next Tab goes", () => {
  const closing = (closings?: unknown[]) => (siteStates(modelled(closings), "2.4.3") as { blockers: { afterClosing: Record<string, unknown> }[] }).blockers[0]!.afterClosing;
  const row = closing([{ blocker: "cookies", page: "https://site.nl/", focus: null, nextTabStop: { tag: "a", text: "Contact", region: "footer" } }]);
  assert.deepEqual([row.examined, row.nextTabStop], [true, 'a "Contact" [footer]']);
  assert.match(String(row.focusAfterClosing), /geen element/);
  assert.deepEqual(closing(), { examined: false });
});

test("a state tells 4.1.3 which text came up outside a live region, and no other criterion", () => {
  assert.match(json(siteStates(modelled(), "4.1.3")), /3 routes gevonden/);
  assert.doesNotMatch(json(siteStates(modelled(), "2.4.3")), /3 routes gevonden/);
});
